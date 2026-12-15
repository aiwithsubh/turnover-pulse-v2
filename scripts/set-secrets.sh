#!/usr/bin/env bash
# Sets the two model keys as Worker secrets, then deploys. Works from any folder.
# Wrangler asks for each key and does not echo it. Nothing is stored in this file or the repo.
set -e
cd "$(dirname "$0")/.."
npx wrangler secret put GROQ_API_KEY --config worker/wrangler.toml
npx wrangler secret put GEMINI_API_KEY --config worker/wrangler.toml
npm run worker:deploy
curl -s https://turnover-pulse-api.turnover-pulse.workers.dev/health
echo
