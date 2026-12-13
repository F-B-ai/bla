#!/usr/bin/env bash
# ============================================================
# PUBBLICA ESSĒRE DA GOOGLE CLOUD SHELL
#
# Serve solo quando GitHub Actions non può pubblicare. Fa le
# stesse cose di .github/workflows/firebase-deploy.yml, con gli
# stessi controlli di qualità, ma usa l'accesso Google di chi lo
# avvia: nessuna chiave da copiare.
#
# Ordine: funzioni → regole Firestore → regole Storage → app.
# Le funzioni vanno per prime, così l'app nuova non arriva mai
# online prima delle funzioni che le servono.
#
# Uso, in Cloud Shell:
#   bash <(curl -sL https://raw.githubusercontent.com/F-B-ai/bla/claude/fitness-coaching-app-TAwci/fitness-app/scripts/pubblica-da-cloud-shell.sh)
# ============================================================
set -euo pipefail

RAMO="${1:-claude/fitness-coaching-app-TAwci}"
PROGETTO="essere-3fe6f"
CARTELLA="$HOME/essere-pubblica"

passo() { printf '\n=== %s ===\n' "$1"; }

passo "1/7 Scarico il codice (ramo $RAMO)"
rm -rf "$CARTELLA"
git clone --quiet --depth 1 --branch "$RAMO" https://github.com/F-B-ai/bla.git "$CARTELLA"
cd "$CARTELLA/fitness-app"
echo "Versione: $(git log -1 --format='%h  %s')"

passo "2/7 Installo (5-10 minuti)"
npm install --legacy-peer-deps --no-audit --no-fund --loglevel=error
npm install --no-audit --no-fund --loglevel=error --prefix functions

passo "3/7 Controlli di qualità"
npx jest --ci --silent
node scripts/check-colors.js
node scripts/check-rules.js

passo "4/7 Preparo l'app e il sito"
npm run build:web
node scripts/build-sito.js

passo "5/7 Accesso a Firebase"
FB="npx firebase-tools"
if ! $FB projects:list --non-interactive >/dev/null 2>&1; then
  echo "Serve l'accesso: apri il link che compare, scegli il tuo account Google e incolla qui il codice."
  $FB login --no-localhost
fi

passo "6/7 Pubblico funzioni e regole"
$FB deploy --only functions --project "$PROGETTO" --non-interactive --force \
  || { echo "Riprovo tra 20 secondi…"; sleep 20; $FB deploy --only functions --project "$PROGETTO" --non-interactive --force; }
$FB deploy --only firestore:rules,firestore:indexes --project "$PROGETTO" --non-interactive \
  || { sleep 10; $FB deploy --only firestore:rules,firestore:indexes --project "$PROGETTO" --non-interactive; }
$FB deploy --only storage --project "$PROGETTO" --non-interactive \
  || { sleep 10; $FB deploy --only storage --project "$PROGETTO" --non-interactive; }

passo "7/7 Pubblico l'app e il sito"
$FB deploy --only hosting --project "$PROGETTO" --non-interactive

cd "$HOME"
rm -rf "$CARTELLA"
printf '\nPUBBLICAZIONE COMPLETATA. Scrivi a Claude: «finito».\n'
