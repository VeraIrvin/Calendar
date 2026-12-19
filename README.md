# Planner

Подготовка локальной среды на Debian. Для проекта выбраны Node.js 24 LTS и PostgreSQL 18.

1. Выполните `mise install` в папке проекта.
2. При первой настройке создайте `.env` по образцу `.env.example` с правами `600`. Задайте случайный пароль для базы в `PLANNER_DB_PASSWORD`. Храните рабочие токены в этом же локальном файле.
3. Создайте каталоги данных командами `install -d -m 700 .local` и `install -d -m 755 .local/postgres`. Внешний каталог закрывает доступ другим пользователям Debian, а внутренний доступен процессу PostgreSQL в контейнере.
4. Запустите базу командой `podman compose -f compose.dev.yaml up -d --wait`. Она доступна на `127.0.0.1:55432`, данные хранятся в `.local/postgres`.

Для остановки базы используйте `podman compose -f compose.dev.yaml stop`.
