#!/usr/bin/env bash
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cache="$here/.cache"
cmake="$cache/cmake-3.31.6-linux-x86_64/bin/cmake"
original="$cache/llama.cpp-b12125"
source="$cache/grammar-source-v2"
fixture="$cache/grammar-fixture-v2"
build="$cache/grammar-build-v2"
gguf="$here/../agentRuntime7B/.cache/qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf"
template="$original/models/templates/Qwen-Qwen2.5-7B-Instruct.jinja"
[[ -x "$cmake" && -f "$gguf" ]]
[[ ! -e "$source" && ! -e "$fixture" && ! -e "$build" ]] || { echo 'V2 paths already exist; inspect evidence instead of overwriting.'; exit 2; }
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
exec > >(tee "$cache/grammar-commands-v2.log") 2>&1
set -x
"$cmake" --version
sha256sum "$here/singleCall.patch" "$here/singleCallV2.patch" "$here/grammarRegressionV2.cpp"
timeout 600s "$cmake" -S "$fixture" -B "$build" -DLLAMA_SOURCE="$source" -DREGRESSION_SOURCE="$here/grammarRegressionV2.cpp" \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DLLAMA_BUILD_COMMON=ON \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_EXAMPLES=OFF \
  -DLLAMA_BUILD_SERVER=OFF -DLLAMA_BUILD_APP=OFF -DLLAMA_BUILD_UI=OFF \
  -DGGML_CUDA=OFF -DGGML_HIP=OFF -DGGML_VULKAN=OFF -DGGML_METAL=OFF \
  -DGGML_SYCL=OFF -DGGML_OPENCL=OFF -DGGML_NATIVE=OFF -DGGML_CCACHE=OFF

buildFixture() {
  timeout 600s "$cmake" --build "$build" --target grammarRegression -j2
}

runFixture() {
  local version=$1 mode=$2 expected=$3 status=$4 actual=0
  local evidence="$cache/grammar-$version-$mode-v2"
  mkdir "$evidence"
  (cd "$evidence"; timeout 120s "$build/grammarRegression" "$mode" "$template" "$gguf" > regression.log 2> parser.log) || actual=$?
  [[ "$actual" == "$status" ]]
  grep -qx "$expected" "$evidence/regression.log"
  grep '^SUMMARY' "$evidence/regression.log"
}

buildFixture
runFixture baseline original 'SUMMARY checks=104 passed=92 failed=12' 1
cp "$build/grammarRegression" "$cache/grammar-baseline-v2.bin"
patch -d "$source" -p1 < "$here/singleCall.patch"
buildFixture
runFixture rejected-v1 original 'SUMMARY checks=104 passed=100 failed=4' 1
cp "$build/grammarRegression" "$cache/grammar-rejected-v1-v2.bin"
patch -d "$source" -R -p1 < "$here/singleCall.patch"
patch -d "$source" -p1 < "$here/singleCallV2.patch"
buildFixture
runFixture candidate original 'SUMMARY checks=104 passed=104 failed=0' 0
runFixture candidate extended 'SUMMARY checks=2240 passed=2240 failed=0' 0
sha256sum "$build/grammarRegression" "$source/common/chat-auto-parser-generator.cpp"
