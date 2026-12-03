# Time Machine — приватная доставка PH9873

GCC: [grach-control-center#38](https://github.com/Grach31/grach-control-center/pull/38).
My Space: [irina-mods#48](https://github.com/Grach31/irina-mods/pull/48).

Изолированный стенд, без рабочего Supabase, без OpenRouter и без публикации.
Карточка собрана из уже проверенного материала PH9873 и утверждённых
редакционных вариантов; новый ИИ-запрос не выполнялся.

## Что проверено

- Оригинал из официального CC0-пакета Paris Musées: 5730×3698,
  3 059 286 байт, SHA-256 `1a314a2fb8761ff4dd4db40d5f5843e10700accc1042dbd92c63054a4b3e0cef`.
  Байты совпали с зафиксированным значением; перекодирования нет.
- Доставка существующим Publisher GCC в приватный контур
  `myspace-moda-drafts/history/paris-le-bon-marche-fashion-show-1925/`.
- Манифест: SHA-256 `5590d66dde5f70282b2aae19feb15eaa75b6695c356bba3ac9748623cb2c1ca1`.
- Обратное чтение: оба объекта прочитаны заново, SHA-256 и точные байты совпали.
- Повторная доставка: `already_private`, 0 новых записей, одна запись
  `time_machine_deliveries`.
- Посторонний читатель без политики бакета: отказ, карточка не загружена.
- Публичный каталог `style-time-machine.json` не изменялся.

## Файлы

- `manifest.json` — доставленный манифест (публичные музейные данные).
- `delivery-report.json` — результат первой и повторной доставки.
- `owner-read.json` — обратное чтение владельческим reader, хеш и размер фото.
- `preview.html`, `preview-desktop.png`, `preview-mobile.html`,
  `preview-mobile.png` — визуальный предпросмотр карточки.
  Фото в предпросмотре уменьшено; в хранилище лежит оригинал.

## Команды

GCC: `python -m unittest test_time_machine_delivery` — 6/6;
полный набор — 666 тестов, 4 предсуществующих FAIL `test_panel_process_job`.
GitHub Core regression на коде GCC `969ab58ad50cabe3ec91209464212e8195210cfa` —
[успешно на ubuntu-24.04 и windows-latest](https://github.com/Grach31/grach-control-center/actions/runs/47206601511).

My Space: `python -m unittest discover -s tests` — 31/31;
`node --test tests/private-history.test.mjs` — 6/6;
`node --test tests/*.test.mjs` — 100 тестов, 88 pass, 12 средозависимых FAIL,
идентичных базе `main` на Node 26 (`.ts`-импорт внутри `vm`).

## Откат

Удалить три политики `myspace_private_history_*`, при необходимости удалить
объекты `history/`, вернуть предыдущий SHA GCC. Бакет, Moda-черновики и
публичный каталог не затрагиваются.
