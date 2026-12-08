# Миграция на Telegram Serverless

Telegram запускает JS-модули во встроенном V8 и доставляет обновления через управляемый webhook. Реализация лежит в `tgcloud/`, настройки расписаний — в `tgcloud.jsonc`. Docker-версия остаётся доступной для отката. См. [документацию Telegram Serverless](https://core.telegram.org/bots/serverless/).

Нужны доступ к Serverless для выбранного бота в `@BotFather`, отдельный CLI Access token, Node.js 18+ для CLI (24.10+ для локальных тестов) и Python 3.11+ для экспорта. Используйте того же бота при боевом переносе, чтобы сохранить его членство и права. Serverless SDK вызывает Bot API от его имени. `BOT_TOKEN` нужен только старому контейнеру и для отката.

## План

1. На отдельном тестовом боте проверить схему, импорт и доставку. Выбрать тестовую группу и канал, дать боту права на получение медиа и публикацию в канал. Для тестового бота зарегистрировать новый чат через `/track`, поскольку ID групп в экспорте останутся прежними.
2. Выбрать тихое окно. Остановить polling, сделать резервную копию SQLite и экспортировать allowlist.
3. На боевом боте применить схему, проверить целевой канал, импортировать allowlist и сверить счётчики.
4. Включить облачную обработку, загрузить обработчики с расписаниями и проверить webhook и сценарии из списка ниже.

## Команды переключения

Установите CLI в корне репозитория и запустите локальные тесты. Ниже используется PowerShell 7.3+ с обычным режимом `$PSNativeCommandArgumentPassing` для `node`, чтобы передача JSON не зависела от обёртки `npm.cmd`.

```powershell
npm.cmd install --no-save --no-package-lock @tgcloud/cli@0.3.0
npm.cmd test
$tgcli = './node_modules/@tgcloud/cli/bin/tgcloud.js'
```

На боевом сервере остановите текущий контейнер и сохраните остановленную БД вместе с файлами `-wal` и `-shm`, если они остались. Запустите экспорт на той же машине или на полной копии. Подставьте фактический `DATABASE_PATH` из вашей установки. Имя выходного файла должно быть новым; `data/` исключён из Git.

```powershell
docker compose stop forwardbot
if ($LASTEXITCODE -ne 0) { throw 'Legacy bot stop failed' }
# Back up the SQLite database and any remaining -wal and -shm files here.
python scripts/export_tracked_chats.py data/bot.sqlite3 --out data/tracked-chats.tgcloud.jsonl
if ($LASTEXITCODE -ne 0) { throw 'Allowlist export failed' }
```

Получите CLI Access token в `@BotFather → бот → Serverless → CLI Access`. Если пункт недоступен, переключение откладывается до получения доступа. С этого момента держите polling остановленным. `login` хранит CLI token в локальном `.tgcloud/`; для репетиции на другом боте используйте отдельную рабочую копию репозитория.

```powershell
node $tgcli login
node $tgcli status
node $tgcli diff
node $tgcli push tgcloud/schema.js
node $tgcli migrate --dry-run
node $tgcli migrate
```

Сначала разворачивается только схема. Если у бота есть прежние Serverless-модули или расписания, проверьте diff перед полным `push`: он синхронизирует весь набор модулей и расписаний проекта.

Укажите реальные `ADMIN_ID` и `TARGET_CHANNEL_ID` из `.env` (числовой ID либо `@username` в кавычках). `configure` проверяет права бота и сохраняет числовой ID канала. Служебный `migrateState` вызывается через CLI, публичного обработчика для импорта нет.

```powershell
node $tgcli run tasks/migrateState '{"action":"configure","adminId":123456789,"targetChannel":"@your_target_channel"}'
if ($LASTEXITCODE -ne 0) { throw 'Serverless configuration failed' }
Get-Content data/tracked-chats.tgcloud.jsonl | ForEach-Object {
    node $tgcli run tasks/migrateState $_
    if ($LASTEXITCODE -ne 0) { throw 'Allowlist import failed' }
}
node $tgcli run tasks/migrateState '{"action":"inspect"}'
```

Сравните `chats.total` и `chats.allowed` с выводом экспорта. Импорт повторяем для тех же строк, пока обработка выключена. Он обновляет строки по `chat_id`, поэтому при повторной репетиции используйте свежую облачную БД или проверьте, что в ней нет лишних чатов.

```powershell
node $tgcli run tasks/migrateState '{"action":"enable"}'
if ($LASTEXITCODE -ne 0) { throw 'Serverless enable failed' }
node $tgcli push
if ($LASTEXITCODE -ne 0) { throw 'Serverless deployment failed' }
node $tgcli webhook sync
if ($LASTEXITCODE -ne 0) { throw 'Webhook sync failed' }
node $tgcli webhook
node $tgcli tasks
```

Синхронизируйте webhook без `--drop-pending`. Telegram исключает одновременную работу webhook и `getUpdates`. Обновления, доставленные платформе до загрузки обработчиков, могут быть пропущены, поэтому на время переключения попросите не публиковать медиа в исходные группы. [Webhook Telegram Serverless](https://core.telegram.org/bots/serverless/#webhook) · [Telegram Bot API](https://core.telegram.org/bots/api#getupdates)

## Приёмка

- `/start` и `/chats` отвечают владельцу. Статусы совпадают с экспортом, переключение работает. Чужой аккаунт не меняет allowlist.
- Добавить бота в тестовую группу и удалить его; проверить появление и исчезновение группы. Проверить `/track` в существующей группе.
- Из разрешённой группы копируются фото, видео, документы `image/*` и `video/*`. Из заблокированной группы медиа не копируются.
- Посты от имени группы и от имени канала участника копируются. Ручные пересылки, автоматические пересылки связанного канала и защищённый контент пропускаются.
- У одиночного медиа есть `Source` и ссылка при её наличии. Для приватной супергруппы ссылка работает у её участников, обычная группа без публичной ссылки показывает название.
- Альбом из фотографий и видео приходит одной группой, в исходном порядке и с одной подписью. Отдельно проверить альбом документов и подпись с эмодзи у предела 1024.
- `webhook` показывает `message`, `callback_query` и `my_chat_member`; `tasks` показывает расписания. `inspect` показывает состояния очереди, например `done`, `pending` и `failed`.

Альбом ждёт три секунды после последнего полученного элемента. Если часть обновлений придёт после отправки, Bot API не позволяет восстановить полный состав альбома. Очередь повторяет явные ответы `429`, а минутное расписание подбирает готовые задания, если разовый запуск не сработал. После неоднозначной ошибки отправки автоматического повтора нет, чтобы не создавать дубликат. Гарантии доставки ровно один раз нет. [Фоновые задачи Telegram](https://core.telegram.org/bots/serverless/#background-tasks)

## Откат

1. Выключите обработку через `node $tgcli run tasks/migrateState '{"action":"disable"}'`. Уже начатая отправка может завершиться, поэтому проверьте очередь через `node $tgcli tasks` перед запуском polling.
2. Снимите webhook методом `deleteWebhook` с `drop_pending_updates: false`, используя локальный `BOT_TOKEN` и не выводя его в логи. Пример для PowerShell с токеном, уже загруженным из секретов в переменную окружения текущего процесса:

   ```powershell
   $result = Invoke-RestMethod -Method Post `
       -Uri "https://api.telegram.org/bot$($env:BOT_TOKEN)/deleteWebhook" `
       -ContentType 'application/json' -Body '{"drop_pending_updates":false}'
   if (!$result.ok -or !$result.result) { throw 'deleteWebhook failed' }
   ```

3. Запустите `docker compose start forwardbot` с исходным volume и проверьте логи. Версии allowlist расходятся после переключения, поэтому изменения из облака нужно сверить вручную. Задания, уже принятые облачной очередью, не возвращаются в polling. [Bot API deleteWebhook](https://core.telegram.org/bots/api#deletewebhook)
