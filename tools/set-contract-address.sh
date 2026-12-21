#!/usr/bin/env bash
# After deploying ForgeRewards v2, point every page at the new contract:
#   tools/set-contract-address.sh 0xYourNewForgeRewardsAddress
set -euo pipefail
NEW="${1:?usage: $0 0xNewForgeRewardsAddress}"
[[ "$NEW" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "not an address: $NEW"; exit 1; }
OLD="0xF7e080353c5553655F5589e477610191834e0803"
SHORT_OLD="0xF7e0...0803"
SHORT_NEW="${NEW:0:6}...${NEW: -4}"
cd "$(dirname "$0")/.."
for f in *.html README.md; do
  sed -i.bak -e "s/$OLD/$NEW/gI" -e "s/$SHORT_OLD/$SHORT_NEW/g" "$f" && rm -f "$f.bak"
done
grep -l "$NEW" *.html README.md
