#!/bin/sh
# Builds the /watch page for the squeeze sites (mycare = Tamil, myjourney = English):
# a copy of the ₹199 consult VSL page (199-funnel-frontend), served on the squeeze
# domain so the visitor stays on mycare / myjourney after "Watch the Video".
#
# "Book 1:1" shows the normal "Confirm your details" form (name + mobile, pre-filled
# from the squeeze page) and THEN opens the ₹199 payment — same as consult.
# (Direct pay — skipping that form — exists in BookingModal behind VITE_DIRECT_PAY=1,
# but is switched OFF here at the user's request, 2026-11-11.)
#   sh squeeze-pages/build-watch.sh
set -e
cd "$(dirname "$0")/../199-funnel-frontend"
npx vite build --outDir ../squeeze-pages/watch-build --emptyOutDir
# Not part of the public page.
rm -f ../squeeze-pages/watch-build/admin-demo.html
if grep -l "Opening secure payment" ../squeeze-pages/watch-build/assets/*.js >/dev/null 2>&1; then
  echo "direct pay is still ON in the build — expected OFF"; exit 1
fi
echo "watch-build ready (direct pay OFF — Book shows the name/number form first)"
