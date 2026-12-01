#!/bin/sh
# Copies the bundled libraries, language data and fonts from node_modules (run `npm install` first).
# The Liberation fonts are not on npm: download them from
# https://github.com/liberationfonts/liberation-fonts/releases and place the .ttf files in fonts/.
set -e
N=node_modules
cp $N/mupdf/dist/mupdf.js $N/mupdf/dist/mupdf-wasm.js $N/mupdf/dist/mupdf-wasm.wasm vendor/mupdf/
cp $N/mupdf/LICENSE vendor/mupdf/LICENSE
cp $N/fflate/esm/browser.js vendor/fflate/fflate.js
cp $N/tesseract.js/dist/tesseract.esm.min.js $N/tesseract.js/dist/worker.min.js vendor/tesseract/
for v in lstm simd-lstm relaxedsimd-lstm; do cp $N/tesseract.js-core/tesseract-core-$v.wasm.js vendor/tesseract/core/; done
for l in eng nld fra deu tur ron; do cp $N/@tesseract.js-data/$l/4.0.0_best_int/$l.traineddata.gz vendor/tesseract/lang/; done
cp $N/@expo-google-fonts/dancing-script/500Medium/DancingScript_500Medium.ttf fonts/DancingScript-Medium.ttf
cp $N/@expo-google-fonts/great-vibes/400Regular/GreatVibes_400Regular.ttf fonts/GreatVibes-Regular.ttf
cp $N/@expo-google-fonts/caveat/500Medium/Caveat_500Medium.ttf fonts/Caveat-Medium.ttf
echo "Vendor files updated. Run the tests before committing."
