import os
import shutil

ROOT = os.getcwd()
APP = os.path.join(ROOT, 'android', 'app', 'src', 'main')
JAVA = os.path.join(APP, 'java', 'eg', 'priceapp', 'compare')
SRC = os.path.join(ROOT, 'native', 'android')

os.makedirs(JAVA, exist_ok=True)
for name in ('ApkUpdaterPlugin.java', 'MainActivity.java'):
    shutil.copy(os.path.join(SRC, name), os.path.join(JAVA, name))
    print('copied', name)

manifest = os.path.join(APP, 'AndroidManifest.xml')
with open(manifest) as f:
    s = f.read()

if 'REQUEST_INSTALL_PACKAGES' not in s:
    end = s.index('>', s.index('<manifest')) + 1
    s = s[:end] + '\n    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />' + s[end:]
    with open(manifest, 'w') as f:
        f.write(s)
    print('patched AndroidManifest.xml')
else:
    print('AndroidManifest.xml already patched')

print('native updater ready')
