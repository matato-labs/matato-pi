#include "chat-auto-parser.h"
#include "chat.h"
#include "gguf.h"
#include "llama-grammar.h"

#include <fstream>
#include <iostream>
#include <iterator>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

using json = common_json;

static std::string readTemplate(const std::string & path) {
    if (path.size() >= 5 && path.substr(path.size() - 5) == ".gguf") {
        // Metadata only: no model, tensor allocation, backend, or inference context.
        auto * ctx = gguf_init_from_file(path.c_str(), {true, nullptr});
        if (!ctx) { throw std::runtime_error("Cannot read GGUF metadata"); }
        const auto key = gguf_find_key(ctx, "tokenizer.chat_template");
        if (key < 0) { gguf_free(ctx); throw std::runtime_error("Missing template"); }
        std::string result = gguf_get_val_str(ctx, key);
        gguf_free(ctx);
        return result;
    }
    std::ifstream file(path);
    if (!file) { throw std::runtime_error("Cannot read template"); }
    return {std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
}

static bool fullMatch(const std::string & grammar, const std::string & text, bool bytewise) {
    std::unique_ptr<llama_grammar, decltype(&llama_grammar_free_impl)> engine(
        llama_grammar_init_impl(nullptr, grammar.c_str(), "root", false, nullptr, 0, nullptr, 0),
        llama_grammar_free_impl);
    if (!engine) { throw std::runtime_error("Invalid generated grammar"); }
    try {
        // Generated AUTO grammar is its post-trigger grammar; every fixture starts at the trigger.
        if (bytewise) {
            for (char c : text) { llama_grammar_accept_token(*engine, 0, std::string(1, c)); }
        } else {
            llama_grammar_accept_token(*engine, 0, text);
        }
    } catch (const std::runtime_error &) { return false; }
    for (const auto & stack : llama_grammar_get_stacks(engine.get())) {
        if (stack.empty()) { return true; }
    }
    return false;
}

struct Case {
    std::string name;
    std::string text;
    bool accepted;
    size_t calls;
};

static std::vector<Case> cases(bool parallel, const std::string & start, const std::string & end) {
    const std::string object = R"({"name":"search","arguments":{"query":"example"}})";
    const std::string call = start + object + end;
    return {
        {"one", call, true, 1},
        {"one-trailing-space", call + " \n", true, 1},
        {"inside-wrapper", start + object + "," + object + end, parallel, 2},
        {"repeated", call + call, parallel, 2},
        {"repeated-space", call + "  " + call, parallel, 2},
        {"repeated-newline", call + "\n" + call, parallel, 2},
        {"intervening-text", call + "plain text\n" + call, false, 0},
        {"wrong-type", start + R"({"name":"search","arguments":{"query":7}})" + end, false, 0},
        {"missing-query", start + R"({"name":"search","arguments":{}})" + end, false, 0},
        {"broken-json", start + R"({"name":"search","arguments":{"query":"example"})" + end, false, 0},
        {"incomplete", start + object, false, 0},
        {"compact-wrapper", "<tool_call>" + object + "</tool_call>", start == "<tool_call>" && end == "</tool_call>", 1},
        {"second-as-plaintext", call + "\n<tool_call>not JSON</tool_call>", false, 0}
    };
}

static int runTemplate(const std::string & path, int & checks) {
    const auto source = readTemplate(path);
    common_chat_template tmpl(source, "", "");
    autoparser::autoparser analysis;
    analysis.analyze_template(tmpl);
    std::cout << "ANALYSIS mode=" << analysis.tools.format.mode
              << " section=" << json(analysis.tools.format.section_start).dump()
              << " per-call=" << json(analysis.tools.format.per_call_start).dump()
              << " end=" << json(analysis.tools.format.per_call_end).dump() << '\n';
    if (analysis.tools.format.mode != autoparser::tool_format::JSON_NATIVE ||
        !analysis.tools.format.section_start.empty() ||
        analysis.tools.format.per_call_start.find("<tool_call>") == std::string::npos) {
        throw std::runtime_error("Template does not exercise JSON_NATIVE per-call branch");
    }
    std::cout << "TEMPLATE " << path << " bytes=" << source.size() << " JSON_NATIVE per-call\n";
    int failures = 0;
    for (bool parallel : {false, true}) {
            autoparser::generation_params inputs;
            inputs.messages = json::array({{{"role", "user"}, {"content", "Search example"}}});
            inputs.tools = json::parse(R"([{"type":"function","function":{"name":"search","description":"Search","parameters":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"],"additionalProperties":false}}}])");
            inputs.parallel_tool_calls = parallel;
            inputs.tool_choice = COMMON_CHAT_TOOL_CHOICE_AUTO;
            inputs.reasoning_format = COMMON_REASONING_FORMAT_NONE;
            inputs.add_generation_prompt = true;
            auto data = autoparser::peg_generator::generate_parser(tmpl, inputs, analysis);
            if (data.grammar.empty() || !data.grammar_lazy) {
                throw std::runtime_error("Unexpected grammar activation mode");
            }
            for (const auto & test : cases(parallel, analysis.tools.format.per_call_start, analysis.tools.format.per_call_end)) {
                for (bool bytewise : {false, true}) {
                    const bool actual = fullMatch(data.grammar, test.text, bytewise);
                    size_t dispatched = 0;
                    bool parseOk = false;
                    try {
                        common_chat_parser_params params(data);
                        auto msg = common_chat_peg_parse(data.parser, common_chat_input(test.text), false, params);
                        dispatched = msg.tool_calls.size();
                        parseOk = true;
                    } catch (const std::exception &) {}
                    const bool pass = actual == test.accepted &&
                        (!test.accepted || (parseOk && dispatched == test.calls)) &&
                        (parallel || !actual || dispatched <= 1);
                    ++checks;
                    failures += !pass;
                    std::cout << (pass ? "PASS" : "FAIL") << " tool-choice=auto parallel=" << parallel
                              << " bytes=" << bytewise << " case=" << test.name << " full=" << actual
                              << " expected=" << test.accepted << " parsed=" << parseOk << " calls=" << dispatched << '\n';
                }
            }
    }
    return failures;
}

int main(int argc, char ** argv) {
    try {
        if (argc < 2) { throw std::runtime_error("Pass template or GGUF paths"); }
        std::cout.setf(std::ios::unitbuf);
        int checks = 0;
        int failures = 0;
        for (int i = 1; i < argc; ++i) { failures += runTemplate(argv[i], checks); }
        std::cout << "SUMMARY checks=" << checks << " passed=" << checks - failures << " failed=" << failures << '\n';
        return failures ? 1 : 0;
    } catch (const std::exception & error) {
        std::cerr << "BLOCKER " << error.what() << '\n';
        return 2;
    }
}
