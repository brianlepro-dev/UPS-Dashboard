#!/usr/bin/env bash
# bash supply_chain/ns_check/run.sh <YYYY-MM> <folder with the connector pull CSVs> [as-of YYYY-MM]
set -euo pipefail
OUT=$(mktemp -d)
npx esbuild supply_chain/ns_check/run_ns_check.ts --bundle --platform=node --outfile="$OUT/run.js" \
  --alias:@/lib/netsuite=./supply_chain/ns_check/csv_suiteql.ts --alias:@/lib/so-match=./lib/so-match.ts --log-level=warning
NS_LINES_DIR="$2" node "$OUT/run.js" "$1" "Claude via NetSuite connector" "${3:-}"
