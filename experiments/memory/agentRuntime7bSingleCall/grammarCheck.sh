#!/usr/bin/env bash
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cache="$here/.cache"
# Optional portable CMake stays entirely inside the experiment cache.
export PATH="$cache/cmake-3.31.6-linux-x86_64/bin:$PATH"
original="$cache/llama.cpp-b12125"
source="$cache/grammar-source"
fixture="$cache/grammar-fixture"
build="$cache/grammar-build"
gguf="$here/../agentRuntime7B/.cache/qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf"
[[ -d "$original" && -f "$gguf" ]]
# Never reuse another build, archive, or hard-linked source tree.
[[ ! -e "$source" && ! -e "$fixture" && ! -e "$build" ]] || { echo 'Isolated grammar paths already exist; inspect before rerunning.'; exit 2; }
mkdir -p "$fixture"
cp -a -- "$original" "$source"
cat > "$fixture/CMakeLists.txt" <<'CMAKE'
cmake_minimum_required(VERSION 3.16)
project(grammarRegression LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 17)
add_subdirectory("${LLAMA_SOURCE}" llama)
add_executable(grammarRegression "${REGRESSION_SOURCE}")
target_include_directories(grammarRegression PRIVATE "${LLAMA_SOURCE}/src" "${LLAMA_SOURCE}/common")
target_link_libraries(grammarRegression PRIVATE llama-common llama)
CMAKE
exec > >(tee "$cache/grammar-commands.log") 2>&1
set -x
sha256sum "$cache/upstreamSource.tar.gz" "$original/common/chat-auto-parser-generator.cpp" "$here/grammarRegression.cpp" "$here/singleCall.patch"
timeout 600s cmake -S "$fixture" -B "$build" -DLLAMA_SOURCE="$source" -DREGRESSION_SOURCE="$here/grammarRegression.cpp" \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DLLAMA_BUILD_COMMON=ON \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_EXAMPLES=OFF \
  -DLLAMA_BUILD_SERVER=OFF -DLLAMA_BUILD_APP=OFF -DLLAMA_BUILD_UI=OFF \
  -DGGML_CUDA=OFF -DGGML_HIP=OFF -DGGML_VULKAN=OFF -DGGML_METAL=OFF \
  -DGGML_SYCL=OFF -DGGML_OPENCL=OFF -DGGML_NATIVE=OFF -DGGML_CCACHE=OFF \
  2>&1 | tee "$cache/grammar-configure.log"
timeout 600s cmake --build "$build" --target grammarRegression -j2 2>&1 | tee "$cache/grammar-baseline-build.log"
template="$original/models/templates/Qwen-Qwen2.5-7B-Instruct.jinja"
set +e
timeout 120s "$build/grammarRegression" "$template" "$gguf" > "$cache/grammar-baseline.log" 2>&1
baseline=$?
set -e
[[ "$baseline" == 1 ]]
grep -qx 'SUMMARY checks=104 passed=92 failed=12' "$cache/grammar-baseline.log"
[[ $(grep -c '^FAIL .*parallel=0 .*case=repeated' "$cache/grammar-baseline.log") == 12 ]]
cp "$build/grammarRegression" "$cache/grammar-baseline.bin"
grep -E 'FAIL .*parallel=0 .*case=repeated .*full=1' "$cache/grammar-baseline.log"
grep SUMMARY "$cache/grammar-baseline.log"
patch -d "$source" -p1 < "$here/singleCall.patch"
diff -u --label a/common/chat-auto-parser-generator.cpp --label b/common/chat-auto-parser-generator.cpp \
  "$original/common/chat-auto-parser-generator.cpp" "$source/common/chat-auto-parser-generator.cpp" > "$cache/generated-singleCall.patch" || [[ $? == 1 ]]
cmp "$here/singleCall.patch" "$cache/generated-singleCall.patch"
timeout 600s cmake --build "$build" --target grammarRegression -j2 2>&1 | tee "$cache/grammar-patched-build.log"
set +e
timeout 120s "$build/grammarRegression" "$template" "$gguf" > "$cache/grammar-patched.log" 2>&1
patched=$?
set -e
grep SUMMARY "$cache/grammar-patched.log"
sha256sum "$cache/grammar-baseline.bin" "$cache/cmake-3.31.6-linux-x86_64.tar.gz" "$here/grammarRegression.cpp" "$here/singleCall.patch"
sha256sum "$build/grammarRegression" "$source/common/chat-auto-parser-generator.cpp" "$original/common/chat-auto-parser-generator.cpp" \
  "$cache/grammar-baseline.log" "$cache/grammar-patched.log" "$here/grammarCheck.sh"
[[ "$patched" == 0 ]]
grep -qx 'SUMMARY checks=104 passed=104 failed=0' "$cache/grammar-patched.log"
