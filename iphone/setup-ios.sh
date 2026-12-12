#!/usr/bin/env bash
# Creates the iPhone project. Runs on a Mac (GitHub Actions macOS runner, or your own Mac with Xcode).
# Unlike the Android shell, the app files are packaged inside the app (Apple rejects apps that only show a website).
set -euo pipefail
cd "$(dirname "$0")"
VERSION_NAME="${VERSION_NAME:-1.0.0}"
BUILD_NUMBER="${BUILD_NUMBER:-1}"

# 1. the web app, with the live settings, into www/
( cd .. && CF_PAGES_BRANCH=main bash scripts/build-pages.sh app )
rm -rf www && mkdir -p www && cp -R ../dist/app/. www/ && rm -f www/_headers www/sw.js

# 2. the Xcode project
npm install --no-audit --no-fund
[ -d ios ] || npx cap add ios
npx cap sync ios

# 3. what the app asks permission for, in the words the iPhone shows the driver
P=ios/App/App/Info.plist
pb() { /usr/libexec/PlistBuddy -c "$1" "$P" 2>/dev/null || true; }
pb "Delete :NSLocationWhenInUseUsageDescription"; pb "Add :NSLocationWhenInUseUsageDescription string Kept uses your location to count the miles you drive for your mileage log."
pb "Delete :NSLocationAlwaysAndWhenInUseUsageDescription"; pb "Add :NSLocationAlwaysAndWhenInUseUsageDescription string Allow Always so Kept keeps counting miles while you use your gig app or the screen is off."
pb "Delete :NSCameraUsageDescription"; pb "Add :NSCameraUsageDescription string Kept uses the camera to read receipts and pay screens. Photos stay on your phone."
pb "Delete :NSPhotoLibraryUsageDescription"; pb "Add :NSPhotoLibraryUsageDescription string Choose a receipt or pay screenshot for Kept to read."
pb "Delete :NSMicrophoneUsageDescription"; pb "Add :NSMicrophoneUsageDescription string Kept listens only when you tap the microphone to add a ride or expense by voice."
pb "Delete :NSSpeechRecognitionUsageDescription"; pb "Add :NSSpeechRecognitionUsageDescription string Your words are turned into text so Kept can fill in the amount for you."
pb "Delete :UIBackgroundModes"; pb "Add :UIBackgroundModes array"; pb "Add :UIBackgroundModes:0 string location"
pb "Set :CFBundleShortVersionString $VERSION_NAME"; pb "Set :CFBundleVersion $BUILD_NUMBER"
echo "iPhone project ready: iphone/ios/App/App.xcodeproj"
