import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

const cameraPluginPath = path.join(
  root,
  'node_modules/@capacitor/camera/android/src/main/java/com/capacitorjs/plugins/camera/CameraPlugin.kt'
);
if (fs.existsSync(cameraPluginPath)) {
  let content = fs.readFileSync(cameraPluginPath, 'utf8');
  content = content
    .replace('private const val CAMERA = "camera"', 'const val CAMERA = "camera"')
    .replace('private const val PHOTOS = "photos"', 'const val PHOTOS = "photos"')
    .replace('private const val SAVE_GALLERY = "saveGallery"', 'const val SAVE_GALLERY = "saveGallery"')
    .replace(
      'private const val READ_EXTERNAL_STORAGE = "readExternalStorage"',
      'const val READ_EXTERNAL_STORAGE = "readExternalStorage"'
    );
  fs.writeFileSync(cameraPluginPath, content, 'utf8');
}

const ionCameraFlowPath = path.join(
  root,
  'node_modules/@capacitor/camera/android/src/main/java/com/capacitorjs/plugins/camera/IonCameraFlow.kt'
);
if (fs.existsSync(ionCameraFlowPath)) {
  let content = fs.readFileSync(ionCameraFlowPath, 'utf8');
  content = content.replace(
    '                processResultEditFromGallery(intent)\n                lastEditUri = null',
    '                intent?.let { processResultEditFromGallery(it) }\n                lastEditUri = null'
  );
  fs.writeFileSync(ionCameraFlowPath, content, 'utf8');
}

const capacitorWebViewPath = path.join(
  root,
  'node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/CapacitorWebView.java'
);
if (fs.existsSync(capacitorWebViewPath)) {
  let content = fs.readFileSync(capacitorWebViewPath, 'utf8');
  if (!content.includes('TYPE_TEXT_FLAG_NO_SUGGESTIONS')) {
    content = content.replace(
      '        return super.onCreateInputConnection(outAttrs);',
      `        InputConnection ic = super.onCreateInputConnection(outAttrs);
        if (outAttrs != null) {
            // Strip out NO_SUGGESTIONS so Gboard/system keyboards always show candidate words
            outAttrs.inputType &= ~EditorInfo.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
            if ((outAttrs.inputType & EditorInfo.TYPE_MASK_CLASS) == EditorInfo.TYPE_CLASS_TEXT) {
                outAttrs.inputType |= EditorInfo.TYPE_TEXT_FLAG_AUTO_CORRECT;
                outAttrs.inputType |= EditorInfo.TYPE_TEXT_FLAG_AUTO_COMPLETE;
                outAttrs.inputType |= EditorInfo.TYPE_TEXT_FLAG_CAP_SENTENCES;
            }
            if (outAttrs.privateImeOptions != null) {
                outAttrs.privateImeOptions = outAttrs.privateImeOptions
                    .replace("nm", "")
                    .replace("noMicrophoneKey", "");
                if (outAttrs.privateImeOptions.trim().isEmpty()) {
                    outAttrs.privateImeOptions = null;
                }
            }
        }
        return ic;`
    );
    fs.writeFileSync(capacitorWebViewPath, content, 'utf8');
  }
}

const splashScreenPluginPath = path.join(
  root,
  'node_modules/@capacitor/splash-screen/android/src/main/java/com/capacitorjs/plugins/splashscreen/SplashScreen.java'
);
if (fs.existsSync(splashScreenPluginPath)) {
  let content = fs.readFileSync(splashScreenPluginPath, 'utf8');
  // 1. Initialize isVisible = true BEFORE registering setKeepOnScreenCondition so Android 12+ KeepOnScreenCondition
  // never sees isVisible == false on the first onPreDraw pass and never re-inflates a second synthetic SplashScreenView.
  if (!content.includes('// [BuzzPatch] Atomic Android 12+ splash keep-on-screen gate')) {
    content = content.replace(
      `        activity.runOnUiThread(() -> {
            androidx.core.splashscreen.SplashScreen windowSplashScreen = androidx.core.splashscreen.SplashScreen.installSplashScreen(
                activity
            );
            windowSplashScreen.setKeepOnScreenCondition(() -> isVisible || isHiding);`,
      `        activity.runOnUiThread(() -> {
            // [BuzzPatch] Atomic Android 12+ splash keep-on-screen gate
            isVisible = true;
            isHiding = false;
            androidx.core.splashscreen.SplashScreen windowSplashScreen = androidx.core.splashscreen.SplashScreen.installSplashScreen(
                activity
            );
            windowSplashScreen.setKeepOnScreenCondition(() -> isVisible);`
    );
    content = content.replace(
      `            if (config.getLaunchFadeOutDuration() > 0) {`,
      `            if (false && config.getLaunchFadeOutDuration() > 0) {`
    );
    content = content.replace(
      `                    // Start Timer On First Run
                    if (!isVisible && !isHiding) {
                        isVisible = true;`,
      `                    // Start Timer On First Run
                    if (isVisible && !isHiding) {
                        isHiding = true;`
    );
    content = content.replace(
      `                            if (settings.isAutoHide()) {
                                isVisible = false;
                                onPreDrawListener = null;
                                content.getViewTreeObserver().removeOnPreDrawListener(this);
                            }`,
      `                            isHiding = false;
                            if (settings.isAutoHide()) {
                                isVisible = false;
                                onPreDrawListener = null;
                                content.getViewTreeObserver().removeOnPreDrawListener(this);
                            }`
    );
    content = content.replace(
      `        if ((Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && config.isFullScreen()) || config.isImmersive()) {
            // Exit fullscreen mode
            Window window = ((Activity) context).getWindow();
            WindowCompat.setDecorFitsSystemWindows(window, true);
        }`,
      `        // [BuzzPatch] Preserve edge-to-edge WindowCompat.setDecorFitsSystemWindows(window, false)`
    );
    fs.writeFileSync(splashScreenPluginPath, content, 'utf8');
  }
}

const localPropertiesPath = path.join(root, 'android/local.properties');
if (fs.existsSync( path.join(root, 'android') )) {
  fs.writeFileSync(localPropertiesPath, 'sdk.dir=C\\:\\\\AndroidSdk\n', 'utf8');
}
