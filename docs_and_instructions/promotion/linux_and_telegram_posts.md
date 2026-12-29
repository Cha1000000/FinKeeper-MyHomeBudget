# Короткие посты для Linux-сообществ и Telegram

## 1. Для Linux-сообществ (LOR / Linux Telegram-чаты / Хабр-посты)

Сделал бесплатный клиент домашней бухгалтерии **FinKeeper24** с нативной поддержкой Linux, синхронизацией на Android и веб-версией.

Под Linux собрано на Compose Desktop (внутри пакетов уже есть JRE 17, отдельно Java ставить не нужно):
- **Arch Linux / CachyOS / Manjaro (AUR):** `yay -S finkeeper24-bin`
- **Ubuntu / Debian:** `.deb` пакет (`sudo apt install ./finkeeper24_*_amd64.deb`)
- **Fedora / openSUSE:** `.rpm` пакет

Что умеет:
- учёт доходов и расходов (встроенный калькулятор в поле суммы);
- месячные лимиты трат по категориям и прогноз с учётом регулярных платежей;
- копилки на цели, которые сразу вычитаются из свободного остатка месяца;
- локальная SQLite + офлайн-работа и синхронизация по WebSocket с Android (RuStore) и браузером;
- без рекламы и без привязки банковских карт.

Страница про Linux-версию и команды установки: https://finkeeper24.ru/linux-budget.html?utm_source=linux_community&utm_medium=post
Все сборки: https://finkeeper24.ru/downloads.html?utm_source=linux_community

---

## 2. Короткий пост для личных / тематических Telegram-каналов

Оказывается, многие до сих пор мучаются с учётом семейного бюджета в Excel: на телефоне на кассе в ячейки не попадёшь, вечером чеки забываются, а отдавать сторонним трекерам доступ к банковским СМС не хочется.

Если нужна простая бесплатная замена таблицам: **FinKeeper24** (`https://finkeeper24.ru/?utm_source=telegram&utm_medium=post`).
Работает в браузере, на Android (RuStore) и на компьютере (Windows, macOS, Linux DEB/RPM/AUR). Без рекламы, с офлайн-режимом, лимитами по категориям и копилками.
