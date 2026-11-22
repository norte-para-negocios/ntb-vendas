#!/usr/bin/env bash
# Liga o pre-commit do repositório (.githooks). Config local deste clone.
cd "$(cd "$(dirname "$0")/.." && pwd)" && /usr/bin/git config core.hooksPath .githooks && echo "pre-commit ligado (.githooks)"
