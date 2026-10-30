#!/usr/bin/env bash
# Reproduces the claim that Solv's deployed adapter is unmodified LayerZero code. It fetches
# LayerZero's Starknet contracts at the reviewed commit, builds `oft_mint_burn` the way LayerZero
# does (Scarb 2.14.0, release), and compares the class hash with the one live on mainnet.
# Needs Scarb 2.14.0 (asdf install scarb 2.14.0) and `npm ci` in scripts/. Not part of the tests.
set -euo pipefail

LZ_REPO="https://github.com/LayerZero-Labs/monorepo-external.git"
LZ_COMMIT="e9c982bdf0ec6ff488b330f6d077e9297e7b6406"
ADAPTER="0x07a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9"
RPC_URL="${STARKNET_RPC_URL:-https://mainnet.nodes.starknet.org/rpc/v0_10}"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/vendor/lz-monorepo-external"
PROTOCOL="apps/project-types/protocol-app/contracts/starknet"
OFT="apps/oft-app/contracts/starknet/oft-mint-burn-starknet"

if [ ! -d "$DEST/.git" ]; then
  git clone --quiet --filter=blob:none --no-checkout "$LZ_REPO" "$DEST"
fi
git -C "$DEST" sparse-checkout set --no-cone \
  "/$PROTOCOL/Scarb.toml" "/$PROTOCOL/layerzero/" "/$PROTOCOL/libs/" "/$OFT/contracts/" "/$OFT/LICENSE"
git -C "$DEST" fetch --quiet --depth 1 origin "$LZ_COMMIT"
git -C "$DEST" -c advice.detachedHead=false checkout --quiet --detach "$LZ_COMMIT"

# oft_mint_burn's Scarb.toml expects pnpm to link the protocol package into node_modules.
LINK_DIR="$DEST/$OFT/node_modules/@layerzerolabs"
mkdir -p "$LINK_DIR"
ln -sfn "$DEST/$PROTOCOL" "$LINK_DIR/protocol-v2-starknet-contracts"

cd "$DEST/$OFT/contracts/oft_mint_burn"
ASDF_SCARB_VERSION=2.14.0 scarb --release build >/dev/null
read -r BUILT DEPLOYED_CLASS < <(node --input-type=module -e "
import fs from 'node:fs';
import { RpcProvider, hash, num } from '$ROOT/scripts/node_modules/starknet/dist/index.mjs';
const sierra = JSON.parse(fs.readFileSync('target/release/oft_mint_burn_OFTMintBurnAdapter.contract_class.json', 'utf8'));
const deployed = await new RpcProvider({ nodeUrl: '$RPC_URL' }).getClassHashAt('$ADAPTER');
console.log(num.toHex(hash.computeContractClassHash(sierra)), num.toHex(deployed));
")

echo "LayerZero source @ $LZ_COMMIT builds to $BUILT"
echo "Solv's adapter on mainnet has class    $DEPLOYED_CLASS"
if [ "$(printf '%s' "$BUILT" | sed -E 's/^0x0*/0x/')" = "$(printf '%s' "$DEPLOYED_CLASS" | sed -E 's/^0x0*/0x/')" ]; then
  echo "MATCH: the deployed adapter is unmodified LayerZero code."
else
  echo "MISMATCH" >&2
  exit 1
fi
