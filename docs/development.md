# Разработка

Локальная среда использует Node.js 24 LTS и PostgreSQL 18. Для запуска на Debian нужны Git, mise, Podman и провайдер Compose.

1. Выполните `mise install` в папке проекта.
2. При первой настройке создайте `.env` по образцу `.env.example` с правами `600`. Задайте случайный пароль в `PLANNER_DB_PASSWORD`. Рабочие токены хранятся в этом локальном файле.
3. Создайте каталоги данных. Внешний каталог доступен владельцу, внутренний доступен PostgreSQL в контейнере.

   ```sh
   install -d -m 700 .local
   install -d -m 755 .local/postgres
   ```

4. Запустите PostgreSQL.

   ```sh
   podman compose -f compose.dev.yaml up -d --wait
   ```

База доступна на `127.0.0.1:55432`. Данные сохраняются в `.local/postgres`. Для остановки базы выполните `podman compose -f compose.dev.yaml stop`.

## Автоматические проверки

GitHub Actions запускает проверку при пуше в `main` и в pull request в эту ветку. Workflow проверяет конфигурацию Compose, запускает чистый PostgreSQL и выполняет запись и чтение во временной таблице. Проверка использует собственный временный пароль.
