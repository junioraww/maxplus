<div align="center">

<img src="static/favicon.png" width="120" height="120" alt="Max+ Logo">

# Max+ Client

**Неофициальный клиент «Макс» с поддержкой сквозного шифрования (E2EE)**

**Поддерживаемые платформы:** Android, iOS 15+, Windows, Linux, macOS

[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue.svg?style=for-the-badge)](LICENSE)
[![Rust](https://img.shields.io/badge/Rust-red?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Tauri](https://img.shields.io/badge/Tauri-24C8D8?style=for-the-badge&logo=tauri&logoColor=white)](https://tauri.app/)
[![Svelte](https://img.shields.io/badge/Svelte-FF3E00?style=for-the-badge&logo=svelte&logoColor=white)](https://svelte.dev/)

</div>

<p align="center">
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/1_chat.png" width="250" alt="Чат" />
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/3_settings.png" width="250" alt="Настройки" />
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/2_digitalid.png" width="250" alt="Цифровой ID" />
</p>

## ✨ Попробовать Max+

[![Download Max+](https://img.shields.io/badge/Скачать_на-maxplus.dev-blue?style=for-the-badge&logo=download&logoColor=white)](https://maxplus.dev/)

## Предостережения

> [!WARNING]
> - Max+ — неофициальный клиент MAX, не связанный с разработчиками оригинального мессенджера.
> - Проект не призывает переходить на MAX с других мессенджеров и создаётся в исследовательских и практических целях (например, при работе белых списков).
> - **Сервер может опознать сторонний клиент** — используйте на свой риск.

## Содержание

- [Особенности](#особенности)
- [Поддержи проект](#-поддержи-проект)
- [Скачивание и установка](#скачивание-и-установка)
- [Вопросы и обратная связь](#вопросы-и-обратная-связь)
- [Разработка](#разработка)
  - [Требования](#требования)
- [Сборка проекта](#сборка-проекта)
- [Сброс данных клиента](#сброс-данных-клиента)
- [План развития](#план-развития)
- [Лицензия](#лицензия)
- [Благодарности](#благодарности)

## Особенности

- **Открытый исходный код** и компактный размер (**5-20 МБ**)
- **Постквантовое сквозное шифрование (E2EE) между пользователями Max+:**
  - Гибридный обмен ключами и подпись Ed25519
  - Шифрование сообщений и медиафайлов, а также режим парольных чатов
  - Разные методы стеганографии через чат, звонки и скрытные изображения
- **Приватность и защита клиента:**
  - Локальное шифрование данных и настроек, блокировка по пин-коду или биометрии (`tauri-plugin-biometry`) и автоблокировка
  - Камуфляж приложения — смена иконки и названия, например, на калькулятор
  - Просмотр и блокировка нежелательных запросов к oneme[.]ru и ok[.]ru
- **Расширяемость и сеть:**
  - Поддержка сторонних плагинов на JS (`.mxp`)
  - Настройка прокси (HTTP и SOCKS), включая звонки и мини-приложения
- **Новые функции:**
  - Скрытные и анимированные аватарки
  - Свои фоны в чаты (кастомные) для обоих собеседников
  - Поддержка цветного текста
  - Мультиаккаунт без ограничений
  - Импорт аккаунтов
- **Остальная функциональность клиента**: мини-приложения, истории, опросы, каналы, звонки с шифрованием, светлая/тёмная темы

**Небольшой размер приложения достигается использованием системного WebView (Tauri)**

## 💖 Поддержи проект!

Понравился Max+ или хочешь поддержать его развитие?  
Твоя поддержка помогает мне уделять больше времени разработке, добавлять новые функции и обслуживать проект.

- 💰 **BTC:** `1FsDaiMXPtEjtfiAoTPDG5s2GXzMSJY5G9`
- 💳 **ETH:** `0x8F6eD9e232dD06b87a68DdD1AF8b1B5AE5aAa070`
- ☕ **[Донат (Tribute)](https://web.tribute.tg/d/RcC)** · **[Boosty](https://boosty.to/catsoft)**

## Скачивание и установка

Актуальные стабильные и пре-релизные сборки для всех платформ публикуются на [**maxplus.dev**](https://maxplus.dev) из GitHub Actions.

**Второй способ** — можно скачивать последние сборки из самой вкладки Actions, там точно такие же файлы (можно проверить хеш SHA256). Для этого нужно войти в аккаунт GitHub.

**Третий способ** — самостоятельная сборка через форк, или скачать исходный код и собрать на Windows 11 / Linux / macOS (инструкции ниже).

### Про обновления

Проверять обновления можно в настройках.  
В клиенте также есть функция автообновлений через Obtainium (Настройки → О приложении → кнопка добавления в Obtainium)

**Зеркала проекта:**

[![GitHub](https://img.shields.io/badge/GitHub-main-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/junioraww/maxplus)
[![GitLab](https://img.shields.io/badge/GitLab-mirror-FC6D26?style=for-the-badge&logo=gitlab&logoColor=white)](https://gitlab.com/junioraww/maxplus)
[![Codeberg](https://img.shields.io/badge/Codeberg-mirror-2185D0?style=for-the-badge&logo=codeberg&logoColor=white)](https://codeberg.org/junioraww/maxplus)

## Вопросы и обратная связь

Перед тем как задать вопрос или сообщить о проблеме, загляните в **[FAQ (частые вопросы)](FAQ.md)** — там разобраны отличия Android-сборок (`foss` / `fcm`), проблемы с WebView2 на Windows, особенности запуска на Linux и другие нюансы.

Об ошибках, предложениях и вопросах можно писать:
- В официальный Telegram: **[t.me/getmaxplus](https://t.me/getmaxplus)**
- В **[GitHub Issues](https://github.com/junioraww/maxplus/issues)**

## Разработка

Модификация кода и Pull Request'ы приветствуются!

### Требования

- **[Bun](https://bun.sh)** (обязателен для скриптов `dev`, `build` и `test`; Node.js используется только для совместимости с `npm install`)
- **[Rust](https://www.rust-lang.org/)** (актуальный stable toolchain)
- Немного знания Svelte 5 и Rust

### Клонирование и установка зависимостей

```sh
# Папка rumax должна находиться рядом с maxplus (или поправьте путь в src-tauri/Cargo.toml)
git clone https://github.com/junioraww/maxplus
git clone -b dev https://github.com/junioraww/rumax
cd maxplus
bun install # Или npm install / pnpm install
bun tauri icon static/favicon.png # Генерирует иконки приложения (важно для запуска)
```

> [!NOTE]
> В `src-tauri/Cargo.toml` плагины `tauri-plugin-biometry` и `tauri-plugin-addressbook` подтягиваются напрямую из GitHub-репозиториев.

### Запуск Development-сервера

```sh
# Desktop-режим (Android/iOS-специфичные функции и плагины недоступны)
bun tauri dev
```

```sh
# Android через ADB (предварительно подключите устройство и включите отладку по USB)
bun tauri android dev
```

```sh
# Опционально, если система по умолчанию использует JDK > 17
JAVA_HOME=/usr/lib/путь_к_jdk_17 bun tauri android dev
```

Чтобы ускорить hot-reload на Android, создайте `src-tauri/tauri.android.conf.json` на основе `tauri.conf.json` и укажите в `build.devUrl` локальный IP-адрес вашего ПК.

- [Установка Android Studio](https://developer.android.com/studio)
- [Подключение устройства Android](https://developer.android.com/codelabs/basic-android-kotlin-compose-connect-device)

### Отладка WebView на Android

При запущенной debug-сборке (`bun tauri android dev`):

Откройте в Chrome/Chromium адрес `chrome://inspect#devices` → выберите `WebView in me.junioraww.max` (или `ru.oneme.app` для FCM-сборки).

### Проверка и тесты
```sh
# Проверка типов Svelte и TypeScript
bun run check
# Установка браузера для Playwright (один раз)
bunx playwright install --with-deps firefox
# Браузерные тесты (Playwright)
bun run test
# Замер запуска веб-интерфейса в Firefox
bun run build
node scripts/measure-startup.mjs
```

Скрипт измеряет время от начала навигации до первого кадра со списком чатов
после удаления заставки. Для каждой задержки подключения (0 и 1200 мс)
он выводит семь замеров в новых браузерных контекстах и медиану.
Для сравнения двух сборок передайте их каталоги, например
`node scripts/measure-startup.mjs build-before build`. Используются тестовый
аккаунт и локальные данные. Запуск Android-процесса и WebView в замер не входит.

## Сборка проекта

Для сборки под Windows, Linux, iOS, macOS нужна предварительная настройка
([Windows](https://v2.tauri.app/distribute/windows-installer/), [Debian](https://v2.tauri.app/distribute/debian/), [iOS](https://v2.tauri.app/distribute/app-store/), [macOS](https://v2.tauri.app/distribute/macos-application-bundle/))

> [!TIP]
> Самый простой способ собрать проект под любую ОС без настройки локального окружения — воспользоваться **GitHub Actions** в своём форке.

### Сборка под Desktop (Linux, Windows, macOS)

<details>
<summary>Linux (Ubuntu/Debian)</summary>

На Linux в `Cargo.toml` включены `libwebrtc` и `nokhwa`, поэтому помимо стандартных зависимостей Tauri нужны пакеты GStreamer и компилятор **Clang** (в CI используется `clang-21`):

```sh
sudo apt-get update && sudo apt-get install -y \
  libwebkit2gtk-4.1-dev build-essential curl wget file libssl-dev \
  libgtk-3-dev libayatana-appindicator3-dev libjavascriptcoregtk-4.1-dev \
  librsvg2-dev patchelf libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev \
  gstreamer1.0-plugins-base gstreamer1.0-plugins-good \
  gstreamer1.0-pulseaudio gstreamer1.0-alsa gstreamer1.0-gl clang
```

Затем выполните сборку (для Wayland/headless-сред могут пригодиться переменные окружения из CI):

```sh
bun tauri build
```

Готовые пакеты (`.deb` и `.AppImage`) появятся в `src-tauri/target/release/bundle/`.
</details>

<details>
<summary>Windows</summary>

Требуются **Visual Studio Build Tools (MSVC)**, **Rust** и **WebView2**. В корне `maxplus` выполните:

```sh
bun tauri icon static/favicon.png
bun tauri build
```

Готовые установщики (`.exe` / `.msi`) появятся в `src-tauri/target/release/bundle/`.
</details>
<details>
<summary>macOS</summary>
Для сборки универсального `.dmg` (`aarch64` + `x86_64`) добавьте оба Rust-таргета и соберите пакет:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
bun tauri icon static/favicon.png
bun tauri build --target universal-apple-darwin
```
</details>
<details>
<summary>Сборка под Android в среде Linux</summary>


> [!IMPORTANT]
> Локальная сборка Android SDK + NDK занимает ~5–10 ГБ на диске. При желании используйте workflow **Build Pipeline** и **Build Max+ Android** в GitHub Actions.

1. Установите **JDK 17** и `Android Studio`, а внутри неё — `Android SDK` и `Android NDK` (в CI используется `27.3.13750724`).
2. Настройте переменные среды **`ANDROID_HOME`** и **`NDK_HOME`** (и `JAVA_HOME`, если в системе несколько версий JDK).
3. Инициализируйте Android-проект (если `tauri android init` сгенерирует Gradle 9, при ошибках совместимости используйте Gradle `8.14.3` как в CI) и сгенерируйте иконки:
   ```sh
   bun tauri android init
   bun tauri icon static/favicon.png
   ```
4. Создайте [Java Keystore](https://v2.tauri.app/distribute/sign/android/#creating-a-keystore-and-upload-key):
   ```sh
   keytool -genkeypair -v \
     -keystore src-tauri/gen/android/app/keystore.jks \
     -keyalg RSA \
     -keysize 2048 \
     -validity 10000 \
     -alias app-release-key
   ```
5. Настройте `keystore.properties`:
   ```sh
   cd src-tauri/gen/android
   cp keystore.properties.example keystore.properties
   nano keystore.properties
   ```
6. Соберите APK:
   ```sh
   # Раздельные APK по архитектурам (меньший размер)
   bun tauri android build --apk --split-per-abi

   # Или единый универсальный APK (включает все ABI)
   bun tauri android build --apk

   # Для сборки конкретной архитектуры:
   bun tauri android build --apk --target aarch64
   ```
   *(По умолчанию собирается flavor `foss`. Для сборки `fcm` используется Gradle-задача вроде `:app:assembleArm64FcmRelease` после сборки Rust-библиотек; см. [build-pipeline.yml](.github/workflows/build-pipeline.yml).)*
</details>
<details>
<summary>Сборка под iOS 15+ на macOS</summary>

В CI используется Xcode 16.4. После установки [зависимостей для iOS](https://v2.tauri.app/start/prerequisites/#ios) и зависимостей проекта:

```sh
rustup target add aarch64-apple-ios
bun tauri ios init
bun tauri icon static/favicon.png
bun tauri ios build --target aarch64 --no-sign
```

Неподписанный IPA появится в `src-tauri/gen/apple/build/arm64/`. Для установки на устройство его нужно подписать (или настроить [Apple Developer и подпись Tauri](https://v2.tauri.app/distribute/sign/ios/) и убрать `--no-sign`).

В GitHub Actions эту сборку выполняют workflow **Build Pipeline** (автоматически при push в `main`) и **Build Max+ iOS** (ручной запуск через `workflow_dispatch`); готовый архив доступен в артефакте `maxplus-ios-unsigned`.
</details>

## Сброс данных клиента

> [!CAUTION]
> Локальные секретные чаты, сессии и ключи шифрования при удалении данных стираются безвозвратно!

- **Linux:**
  ```sh
  rm -rf ~/.local/share/me.junioraww.max
  ```
- **Windows:**
  Удалите папки `%APPDATA%\me.junioraww.max` и `%LOCALAPPDATA%\me.junioraww.max`.
- **macOS:**
  ```sh
  rm -rf ~/Library/Application\ Support/me.junioraww.max
  ```
- **Android / iOS:**
  Очистка кеша и данных приложения в настройках системы (или переустановка приложения).


## План развития

- [x] Мини-приложения
- [x] Уведомления
- [x] Звонки с шифрованием
- [x] Новый дизайн приложения
- [x] Кастомные фоны
- [ ] Шифрование в группах
- [ ] Документация плагинов

## Лицензия

Copyright (C) 2025—2026 @junioraww

Проект распространяется под лицензией [GNU General Public License v3.0](LICENSE) со следующими дополнительными разрешениями в соответствии со статьёй 7 GNU GPLv3 (подробнее см. [NOTICE](NOTICE)):

> **Plugin Exception:**  
> Разрешается использовать, распространять и подключать сторонние плагины (включая пакеты расширений `.mxp`), взаимодействующие с Max+ исключительно через его штатный API плагинов, независимо от условий лицензирования этих плагинов.  
> Данное исключение **не распространяется** на сам исходный код клиента Max+ и любые его прямые модификации. Кодовая база клиента остаётся строго под лицензией GNU GPLv3.

> **Google Play Services / Firebase Exception:**  
> Разрешается линковать и объединять программу с клиентскими библиотеками Google Play Services, Firebase или иными проприетарными Android Platform API от Google LLC.

## Благодарности

- [PyMax](https://github.com/noxzion/PyMax) — исследование Max API (портировано на Rust в репозитории [rumax](https://github.com/junioraww/rumax))
- [Tauri](https://github.com/tauri-apps/tauri) — фреймворк для разработки приложений на WebView
- [aws-lc-rs](https://crates.io/crates/aws-lc-rs), [x25519-dalek](https://crates.io/crates/x25519-dalek), [ed25519-dalek](https://crates.io/crates/ed25519-dalek), [chacha20poly1305](https://crates.io/crates/chacha20poly1305), [argon2](https://crates.io/crates/argon2) и [zeroize](https://crates.io/crates/zeroize) — криптография для постквантового E2EE и защиты локального хранилища
- [rquickjs](https://crates.io/crates/rquickjs) — движок QuickJS для системы плагинов `.mxp`
- [libwebrtc](https://crates.io/crates/libwebrtc) — поддержка WebRTC-звонков на Linux

⭐ **Если проект оказался полезным — поставь звезду!**

<a href="https://www.star-history.com/?repos=junioraww%2Fmaxplus&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=junioraww/maxplus&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=junioraww/maxplus&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=junioraww/maxplus&type=date&legend=top-left" />
 </picture>
</a>
