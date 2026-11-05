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
    if (path.size() < 5 || path.substr(path.size() - 5) != ".gguf") {
        std::ifstream file(path);
        if (!file) { throw std::runtime_error("Cannot read template"); }
        return {std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
    }

    // Metadata only: no model, tensor allocation, backend, or inference context.
    auto * ctx = gguf_init_from_file(path.c_str(), {true, nullptr});
    if (!ctx) { throw std::runtime_error("Cannot read GGUF metadata"); }
    const auto key = gguf_find_key(ctx, "tokenizer.chat_template");
    if (key < 0) { gguf_free(ctx); throw std::runtime_error("Missing template"); }
    std::string result = gguf_get_val_str(ctx, key);
    gguf_free(ctx);
    return result;
}

using Engine = std::unique_ptr<llama_grammar, decltype(&llama_grammar_free_impl)>;

static Engine makeEngine(const std::string & grammar) {
    Engine engine(llama_grammar_init_impl(nullptr, grammar.c_str(), "root", false, nullptr, 0, nullptr, 0),
                  llama_grammar_free_impl);
    if (!engine) { throw std::runtime_error("Invalid generated grammar"); }
    return engine;
}

static bool completed(const Engine & engine) {
    for (const auto & stack : llama_grammar_get_stacks(engine.get())) {
        if (stack.empty()) { return true; }
    }
    return false;
}

static bool fullMatch(const std::string & grammar, const std::string & text, bool bytewise) {
    auto engine = makeEngine(grammar);
    try {
        // AUTO grammar starts at the trigger; every fixture starts at that trigger.
        if (bytewise) {
            for (char c : text) { llama_grammar_accept_token(*engine, 0, std::string(1, c)); }
        } else {
            llama_grammar_accept_token(*engine, 0, text);
        }
    } catch (const std::runtime_error &) { return false; }
    return completed(engine);
}

struct Case {
    std::string name;
    std::string text;
    bool accepted;
    size_t calls;
};

static std::vector<Case> originalCases(bool parallel, const std::string & start, const std::string & end) {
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

static std::vector<std::string> whitespaceCases() {
    std::vector<std::string> all;
    std::vector<std::string> level = {""};
    for (int length = 1; length <= 3; ++length) {
        std::vector<std::string> next;
        for (const auto & prefix : level) {
            for (char c : std::string(" \t\n\r")) { next.push_back(prefix + c); }
        }
        all.insert(all.end(), next.begin(), next.end());
        level = std::move(next);
    }
    all.push_back(std::string(257, ' '));
    all.push_back(std::string(257, '\n'));
    all.push_back(std::string(257, '\t'));
    all.push_back(std::string(257, '\r'));
    std::string mixed;
    for (int i = 0; i < 100; ++i) { mixed += " \t\r\n"; }
    all.push_back(mixed);
    return all;
}

static std::vector<Case> adversarialCases(bool parallel, const std::string & start, const std::string & end) {
    const std::string call = start + R"({"name":"search","arguments":{"query":"example"}})" + end;
    std::vector<Case> result;
    int index = 0;
    for (const auto & whitespace : whitespaceCases()) {
        const auto suffix = std::to_string(++index);
        result.push_back({"whitespace-" + suffix, call + whitespace, true, 1});
        result.push_back({"second-whitespace-" + suffix, call + whitespace + call, parallel, 2});
        result.push_back({"text-whitespace-" + suffix, call + whitespace + "text" + call, false, 0});
    }
    return result;
}

static int checkCase(const common_chat_params & data, const Case & test, bool parallel, bool bytewise) {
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
    std::cout << (pass ? "PASS" : "FAIL") << " tool-choice=auto parallel=" << parallel
              << " bytes=" << bytewise << " case=" << test.name << " full=" << actual
              << " expected=" << test.accepted << " parsed=" << parseOk << " calls=" << dispatched << '\n';
    return !pass;
}

static int checkCases(const common_chat_params & data, const std::vector<Case> & tests, bool parallel, int & checks) {
    int failures = 0;
    for (const auto & test : tests) {
        for (bool bytewise : {false, true}) {
            failures += checkCase(data, test, parallel, bytewise);
            ++checks;
        }
    }
    return failures;
}

static void traceWhitespace(const std::string & grammar, const std::string & call) {
    auto engine = makeEngine(grammar);
    for (const auto & piece : {call, std::string(" "), std::string("\n")}) {
        try {
            llama_grammar_accept_token(*engine, 0, piece);
            std::cout << "STACK piece=" << json(piece).dump() << " complete=" << completed(engine) << " pending=";
            for (const auto & stack : llama_grammar_get_stacks(engine.get())) { std::cout << stack.size() << ','; }
            std::cout << '\n';
        } catch (const std::runtime_error & error) {
            std::cout << "STACK rejected=" << json(piece).dump() << " error=" << error.what() << '\n';
            return;
        }
    }
}

static common_chat_params generate(const common_chat_template & tmpl, autoparser::autoparser & analysis, bool parallel) {
    autoparser::generation_params inputs;
    inputs.messages = json::array({{{"role", "user"}, {"content", "Search example"}}});
    inputs.tools = json::parse(R"([{"type":"function","function":{"name":"search","description":"Search","parameters":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"],"additionalProperties":false}}}])");
    inputs.parallel_tool_calls = parallel;
    inputs.tool_choice = COMMON_CHAT_TOOL_CHOICE_AUTO;
    inputs.reasoning_format = COMMON_REASONING_FORMAT_NONE;
    inputs.add_generation_prompt = true;
    auto data = autoparser::peg_generator::generate_parser(tmpl, inputs, analysis);
    if (data.grammar.empty() || !data.grammar_lazy) { throw std::runtime_error("Unexpected grammar activation mode"); }
    return data;
}

static int runTemplate(const std::string & path, int & checks, bool extended, int index) {
    const auto source = readTemplate(path);
    common_chat_template tmpl(source, "", "");
    autoparser::autoparser analysis;
    analysis.analyze_template(tmpl);
    const auto & format = analysis.tools.format;
    if (format.mode != autoparser::tool_format::JSON_NATIVE || !format.section_start.empty() ||
        format.per_call_start.find("<tool_call>") == std::string::npos) {
        throw std::runtime_error("Template does not exercise JSON_NATIVE per-call branch");
    }
    std::cout << "TEMPLATE " << path << " bytes=" << source.size() << " JSON_NATIVE per-call="
              << json(format.per_call_start).dump() << " end=" << json(format.per_call_end).dump() << '\n';
    int failures = 0;
    for (bool parallel : {false, true}) {
        const auto data = generate(tmpl, analysis, parallel);
        std::ofstream grammar("generated-" + std::to_string(index) + "-" + std::to_string(parallel) + ".gbnf");
        grammar << data.grammar;
        if (!grammar) { throw std::runtime_error("Cannot save generated grammar"); }
        const auto original = originalCases(parallel, format.per_call_start, format.per_call_end);
        traceWhitespace(data.grammar, original.front().text);
        failures += checkCases(data, original, parallel, checks);
        if (extended) {
            failures += checkCases(data, adversarialCases(parallel, format.per_call_start, format.per_call_end), parallel, checks);
        }
    }
    return failures;
}

int main(int argc, char ** argv) {
    try {
        if (argc != 4) { throw std::runtime_error("Pass original|extended and two template/GGUF paths"); }
        const std::string mode = argv[1];
        if (mode != "original" && mode != "extended") { throw std::runtime_error("Invalid mode"); }
        std::cout.setf(std::ios::unitbuf);
        int checks = 0;
        int failures = 0;
        for (int i = 2; i < argc; ++i) { failures += runTemplate(argv[i], checks, mode == "extended", i - 2); }
        std::cout << "SUMMARY checks=" << checks << " passed=" << checks - failures << " failed=" << failures << '\n';
        return failures ? 1 : 0;
    } catch (const std::exception & error) {
        std::cerr << "BLOCKER " << error.what() << '\n';
        return 2;
    }
}
