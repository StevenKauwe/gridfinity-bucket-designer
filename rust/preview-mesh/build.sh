#!/bin/sh
# Pinned rebuild: rustup toolchain install 1.100.1 --target wasm32-unknown-unknown
set -eu
cd "$(dirname "$0")"
rustc --edition=2024 --crate-name preview_mesh --crate-type cdylib --target wasm32-unknown-unknown \
  -C target-feature=+simd128 -C link-arg=-z -C link-arg=stack-size=65536 \
  -C opt-level=3 -C panic=abort -C codegen-units=1 -C lto=fat -C strip=symbols \
  -o ../../web/wasm/preview-mesh.wasm src/lib.rs
chmod 644 ../../web/wasm/preview-mesh.wasm
