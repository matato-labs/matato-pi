#!/usr/bin/env bash
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cache="$here/.cache"
cmake="$cache/cmake-3.31.6-linux-x86_64/bin/cmake"
source="$cache/grammar-source-v2"
build="$cache/server-build-v2"
[[ -x "$cmake" && -d "$source" ]]
grep -qx 'SUMMARY checks=104 passed=104 failed=0' "$cache/grammar-candidate-original-v2/regression.log"
grep -qx 'SUMMARY checks=2240 passed=2240 failed=0' "$cache/grammar-candidate-extended-v2/regression.log"
[[ ! -e "$build" ]] || { echo 'Server V2 build already exists; refusing overwrite.'; exit 2; }
# Verify the tested source still equals pristine upstream plus exactly the V2 patch.
expected=$(mktemp -d "$cache/server-source-check-v2.XXXXXX")
trap 'rm -rf -- "$expected"' EXIT
mkdir -p "$expected/common"
cp "$cache/llama.cpp-b12125/common/chat-auto-parser-generator.cpp" "$expected/common/"
patch -d "$expected" -p1 < "$here/singleCallV2.patch"
cmp "$expected/common/chat-auto-parser-generator.cpp" "$source/common/chat-auto-parser-generator.cpp"
exec > >(tee "$cache/server-commands-v2.log") 2>&1
set -x
"$cmake" --version
sha256sum "$cache/upstreamSource.tar.gz" "$here/singleCallV2.patch" "$source/common/chat-auto-parser-generator.cpp"
timeout 600s "$cmake" -S "$source" -B "$build" \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
  -DLLAMA_BUILD_NUMBER=12125 -DLLAMA_BUILD_COMMIT=7d516e25-single-call-v2 \
  -DLLAMA_BUILD_COMMON=ON -DLLAMA_BUILD_TOOLS=ON -DLLAMA_BUILD_SERVER=ON \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_APP=OFF -DLLAMA_BUILD_UI=OFF \
  -DGGML_CUDA=OFF -DGGML_HIP=OFF -DGGML_VULKAN=OFF -DGGML_METAL=OFF \
  -DGGML_SYCL=OFF -DGGML_OPENCL=OFF -DGGML_NATIVE=OFF -DGGML_CCACHE=OFF
timeout 600s "$cmake" --build "$build" --target llama-server -j2
sha256sum "$build/bin/llama-server"
# This script only compiles. It never executes llama-server or loads weights.
