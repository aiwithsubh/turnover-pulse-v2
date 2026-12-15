#!/usr/bin/env bash
# Records real model replies for demo replay. Asks for your keys privately; they live only in this process's environment.
set -e
cd "$(dirname "$0")/.."
read -r -s -p "GROQ_API_KEY (press Enter to skip): " GROQ_API_KEY; echo
read -r -s -p "GEMINI_API_KEY (press Enter to skip): " GEMINI_API_KEY; echo
export GROQ_API_KEY GEMINI_API_KEY
npm run record
