import re

p = 'android/app/build.gradle'
s = open(p).read()

s = s.replace('android {', '''def APP_VC = (System.getenv("APP_VERSION_CODE") ?: "1").toInteger()
def APP_VN = (System.getenv("APP_VERSION_NAME") ?: "1.0")
android {
    signingConfigs {
        release {
            storeFile file('price-app.keystore')
            storePassword System.getenv("KEYSTORE_PASSWORD")
            keyAlias System.getenv("KEY_ALIAS")
            keyPassword System.getenv("KEYSTORE_PASSWORD")
        }
    }
''', 1)

s = s.replace('versionCode 1', 'versionCode APP_VC')
s = s.replace('versionName "1.0"', 'versionName APP_VN')

s = re.sub(
    r'release \{\s*\n(\s*)minifyEnabled false',
    lambda m: 'release {\n' + m.group(1) + 'signingConfig signingConfigs.release\n' + m.group(1) + 'minifyEnabled false',
    s,
    count=1,
)
s = s.replace('buildTypes {', 'buildTypes {\n        debug {\n            signingConfig signingConfigs.release\n        }', 1)

open(p, 'w').write(s)
print('patched build.gradle')
