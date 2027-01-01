#!/bin/sh
# Produces the page asset from the adjacent package. No toolchain downloads or Pi changes.
set -eu
cd "$(dirname "$0")"
: "${BLOOD_CC:=clang}"
: "${BLOOD_WASM_LD:=wasm-ld}"
export BLOOD_CC BLOOD_WASM_LD
unset BLOOD_CPU

require_version() {
	case "$("$1" --version)" in
		*"$2"*) ;;
		*) echo "Expected $1 --version to contain '$2'" >&2; exit 1 ;;
	esac
}
require_version blood 'blood 0.0.30 ('
require_version "$BLOOD_CC" 'clang version 21.1.8'
require_version "$BLOOD_WASM_LD" 'LLD 21.1.8'

blood test
blood check
blood lint
BLOOD_CPU=-mno-simd128 blood build --release --opt 3 --target wasm32-unknown-unknown \
    --emit cdylib --wasm-stack-size 16384 -o strata.wasm
chmod 644 strata.wasm
