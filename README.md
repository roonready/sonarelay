# SonaRelay

<p align="center"><img src="assets/logo.svg" alt="SonaRelay" width="240"></p>

[Русский](#русский) · [English](#english)

## Русский

SonaRelay показывает текущую композицию Windows в компактном окне поверх других приложений и передаёт звук на сетевой ресивер. GSMTC предоставляет исполнителя, название и обложку. WASAPI Process Loopback захватывает PCM из дерева процессов исходного приложения.

### Запуск

Нужны Windows 11 x64, Node.js и npm. Из папки проекта в PowerShell выполните:

```powershell
npm.cmd ci
npm.cmd start
```

1. Включите музыку во внешнем Chrome, Edge, Firefox или другом Windows-приложении, которое публикует медиасеанс.
2. Для сетевой трансляции выберите интерфейс и ресивер в одной локальной сети. Поддерживаются DLNA, BluOS, Google Cast, AirPlay 2 и Squeezelite.
3. Управляйте треками в исходном приложении. В SonaRelay можно выбрать выход и отрегулировать его громкость.

SonaRelay выбирает воспроизводящий сеанс GSMTC с приоритетом для текущего сеанса Windows. Для трансляции программа должна однозначно определить дерево процессов источника. Захват включает звук одновременно играющих вкладок этого браузера. Локальное воспроизведение продолжается. Выход «Этот компьютер» управляет общей громкостью Windows.

### Audio Scrobbler

В режиме разработчика доступен вход через Keycloak на http://localhost:5173. Запустите обновлённый API и Vite с настроенными OIDC_ISSUER, OIDC_CLIENT_ID и OIDC_CLIENT_SECRET в серверном .env. В Keycloak добавьте точный адрес http://localhost:5173/api/auth/keycloak/callback в Valid redirect URIs клиента. Имя профиля возвращает GET /api/device/session по токену устройства.

В SonaRelay откройте **Настройки → Audio Scrobbler**, укажите `https://music.scrobbler.ru` и нажмите **«Войти»**. В системном браузере войдите в Music Scrobbler, если сессия ещё не открыта, сверьте код с SonaRelay и подтвердите подключение. Включите отправку скробблов и сохраните настройки. SonaRelay хранит отдельный токен устройства в защищённом хранилище Windows. При временном сбое события остаются в очереди.

SonaRelay отправляет метаданные при начале трека и обновляет «Сейчас играет» раз в минуту. Старт, обновление данных, обложка, завершение и зачёт используют один `playbackId`. Пауза, остановка и закрытие SonaRelay завершают текущий статус. Данные Windows передаются в наблюдении `windows-gsmtc`. Блок `client` содержит имя SonaRelay и версию запущенного приложения. Стриминговый сервис по имени приложения не определяется.

В `music.observations[].data.gsmtc` передаются исходные свойства выбранной сессии Windows, включая `MediaProperties` (подзаголовок, жанры и описание потока обложки), `PlaybackInfo` (статус, скорость, перемешивание, повтор и доступные команды) и `TimelineProperties` (границы и позиция по данным Windows). Поля каталога сервер извлекает из наблюдения `windows-gsmtc`. Значения `TimeSpan` передаются в секундах. Позиция сохраняется со снимком метаданных, а её движение само по себе не создаёт новые снимки.

Чтобы изменить адрес, укажите HTTPS-адрес, нажмите «Подключить через сайт» и подтвердите перенос ожидающих скробблов. Незавершённые загрузки обложек для скробблов, уже принятых прежним сервером, останавливаются.

Для JPEG, PNG и WebP из Windows GSMTC SonaRelay вычисляет pHash версии 1 и SHA-256. Байты обложки загружаются по ответу `upload`. Команды зачёта и их метаданные сохраняются в очереди на диске для офлайн-доставки, а ожидающие обложки хранятся в памяти. Уже накопленная очередь с `eventId` отправляется через прежний маршрут с сохранением ключей дедупликации.

## English

SonaRelay is a compact, always-on-top Windows media panel. It displays the artist, track and artwork from GSMTC and relays PCM from the source process tree using WASAPI Process Loopback.

On Windows 11 x64, install Node.js and npm, then run `npm.cmd ci` and `npm.cmd start` in PowerShell from the project directory. Start music in an external browser or another Windows app that publishes a media session. Select a network interface and a receiver on your LAN to stream to DLNA, BluOS, Google Cast, AirPlay 2 or Squeezelite. Control the track in the source app and the output volume in SonaRelay.

Capture requires an identifiable source process tree and includes audio from other playing tabs in the same browser. Local playback continues. **This computer** controls Windows master volume.

## Разработка / Development

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run build
```

[Релизы и обновления / Releases and updates](RELEASE.md) · [История версий / Changelog](CHANGELOG.md) · [Лицензия / License](LICENSE)
