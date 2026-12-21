# Picooc Mini Lite в Tracker

Весы передают BLE-рекламу на Raspberry Pi. Сервис читает результат через BlueZ и Bleak, сохраняет его в SQLite и отправляет по HTTPS в `POST /calendar/api/v1/integrations/picooc/measurements`. Tracker сохраняет замер в общей таблице истории веса PostgreSQL. История открытой страницы обновляется каждые 30 секунд и при возвращении на вкладку. График и статистика используют существующий дневной минимум. В истории видны отдельные замеры, включая одинаковые по весу.

## BLE

Физический экземпляр рекламирует имя `PICOOC-L`; UUID сервисов в его пакетах отсутствуют. BLE-соединение и сопряжение для чтения рекламы не требуются. Ключ Manufacturer Specific Data переменный. Его два байта в порядке little-endian вместе с первыми четырьмя байтами значения образуют адрес весов. Ниже смещения приведены с учётом этих двух байтов.

| Полный размер | Формат | Вес | Дополнительное поле веса | Единицы дисплея |
| --- | --- | --- | --- | --- |
| 16 байт | `39 1f` на смещении 6, готовый результат | 8–9 | 12–13 | 14 |
| 19 байт | `3e 35` на смещении 6, байт 10 равен `03` при измерении и `04` для итога в проверенных захватах | 11–12 | 15–16 | 17 |

Оба веса записаны в big-endian. Первое поле измеряется в 0,05 кг, второе в 0,1 фунта после маскирования старшего бита. Младший байт суммы всего пакета равен `ff`. Сервис проверяет этот байт, диапазон 2–250 кг, согласованность полей веса и совпадение встроенного адреса и адреса BLE. Для замера берётся время первого итогового пакета на Pi. Сервер определяет день в `Europe/Moscow`.

- [BLE Scale Sync, адаптер Mini Lite](https://github.com/KristianP26/ble-scale-sync/blob/ad8cb8aed3b9d2250e37351f326bed61fa0103a7/src/scales/picooc-mini-lite.ts) и [openScale, отдельный обработчик Mini Lite](https://github.com/oliexdev/openScale/blob/916103526ad98767a1286750ba850b64f0aa8381/android_app/app/src/main/java/com/health/openscale/core/bluetooth/scales/PicoocBroadcastHandler.kt) описывают короткий формат. Оба проекта используют GPLv3. Декодер написан по описанию формата и сверялся с перехваченными пакетами.
- [Описание широковещательного формата Picooc Mini](https://1900.live/garden/22-knowledge/%E5%BC%80%E5%8F%91/picooc%E4%BD%93%E8%84%82%E7%A7%A4ble%E5%8D%8F%E8%AE%AE%E5%88%86%E6%9E%90/#4-picooc-mini-广播协议picooc-l) подтверждает смещения длинного формата. Правило готовности для длинного формата проверено на физических пакетах.
- `integrations/picooc/fixtures/mini-lite-19.jsonl` содержит интервалы между пакетами из перехваченного взвешивания, в миллисекундах от первого пакета. Для обезличивания заменены адрес, значения веса и импеданса, пересчитаны дублирующее поле веса и контрольная сумма. Проверка короткого формата использует [публичный пример nRF Connect](https://github.com/oliexdev/openScale/issues/1512#issuecomment-5552649285) с заменённым адресом.

## Установка

На VPS для процесса Planner задайте `PLANNER_PICOOC_TOKEN_SHA256` и перезапустите приложение через текущий способ развёртывания. Миграция выполняется при запуске. Перед обновлением сделайте резервную копию существующей базы. Устройство использует случайный токен из 32 байт в кодировке base64url без заполнения. На VPS хранится SHA-256 от строки токена в виде 64 строчных шестнадцатеричных символов. Передавайте токен на Pi через SSH, храните его в `/etc/picooc-tracker/tracker-token` с правами `0600` и владельцем root.

На Pi с Python 3.11+ установите пакет `bluez` и совместимый Bleak. На проверенной Ubuntu подходят `sudo apt install --no-install-recommends bluez python3-bleak`. Пакет Bleak включает зависимость `dbus-fast`. На Linux зарегистрируйте системную учётную запись сервиса. Она нужна D-Bus для проверки локального UID и не имеет интерактивного входа. Установите файлы из корня репозитория.

```sh
getent passwd picooc-tracker >/dev/null || sudo useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin picooc-tracker
sudo install -d -m 755 /opt/picooc-tracker /etc/systemd/journald@picooc-tracker.conf.d
sudo install -d -m 700 /etc/picooc-tracker
sudo install -m 644 integrations/picooc/{protocol,scan,service}.py /opt/picooc-tracker/
sudo install -m 644 integrations/picooc/picooc-tracker.service /etc/systemd/system/
sudo install -m 644 integrations/picooc/journald.conf /etc/systemd/journald@picooc-tracker.conf.d/limits.conf
sudoedit /etc/picooc-tracker/config
```

Переменные в `/etc/picooc-tracker/config`:

```ini
PICOOC_ADDRESS=02:00:00:00:00:01
PICOOC_ADAPTER=hci0
PICOOC_ENDPOINT=https://verairvin.com/calendar/api/v1/integrations/picooc/measurements
```

Введите фактический адрес из сканера. После сверки веса и настройки ключа включите службу.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now picooc-tracker.service
sudo systemctl status picooc-tracker.service
sudo journalctl --namespace=picooc-tracker -u picooc-tracker.service -f
```

Журнал хранится в RAM с лимитом 8 МБ для пространства имён сервиса. При обновлении установите файлы повторно, выполните `daemon-reload` и `sudo systemctl restart picooc-tracker.service`. Для остановки используйте `sudo systemctl stop picooc-tracker.service`.

## Очередь и диагностика

- Диагностический захват выполняется обычным пользователем. Запускайте его с ограниченными правами на выходной файл: `umask 077; python3 -B /opt/picooc-tracker/scan.py --seconds 60 > capture.jsonl`. После старта встаньте на весы и сверьте итоговый пакет с дисплеем. Для конкретного адреса есть `--address`, для поиска при неизвестном имени есть `--all`.
- Проверьте контроллер через `bluetoothctl show`, службу через `systemctl status bluetooth` и время через `timedatectl`. При отключении BlueZ или остановке сканирования systemd перезапустит процесс.
- SQLite хранится в каталоге состояния `/var/lib/private/picooc-tracker`. Сервис удаляет запись из очереди после ответа 200 или 201 с её идентификатором. Сеть и временные ошибки API приводят к повторным отправкам с прежним UUID. Записи, получившие 400, 409 или 422, сохраняются с кодом ошибки, и дальнейшие замеры отправляются независимо. После устранения причины записи можно вернуть в очередь, очистив их `rejected` при остановленном сервисе. PostgreSQL хранит идентификатор и отпечаток принятого запроса, поэтому повторная доставка не вернёт удалённый пользователем замер в историю.
- Проверки: `python3 -B -m unittest discover -s integrations/picooc` и `npm test` с отдельной базой с суффиксом `_test`.

Для удаления выключите службу через `sudo systemctl disable --now picooc-tracker.service`. Удалите установленный unit, код, конфигурацию и ключ Pi, затем выполните `sudo systemctl daemon-reload`. Удалите `PLANNER_PICOOC_TOKEN_SHA256` из конфигурации сервера и перезапустите Planner. Сохраните каталог состояния, пока в очереди есть нужные замеры. История Tracker остаётся в существующей базе.

## Ограничения

Интеграция переносит вес. Показатели состава тела и отчёты Picooc требуют отдельной проверки алгоритмов и данных. Пакеты не несут времени замера или надёжного уникального номера. Новая фаза измерения или пауза более трёх секунд между итоговыми пакетами открывает новый замер. Если сканер пропустит всю промежуточную фазу и паузу, серия одинаковых пакетов может быть неразличима. Замер во время отключения Bluetooth или питания Pi может быть пропущен. При длительном отключении питания и сети время зависит от часов Raspberry Pi. Совместимость проверялась на фактической 64-битной системе Ubuntu; Raspberry Pi OS 32-bit требует отдельной проверки пакетов и сканирования.
