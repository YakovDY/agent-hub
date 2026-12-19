# Встановлення хаба на Windows і у WSL: перша перевірка

Написано 2026-12-19. Частину 1 (Windows) пройдено на справжньому ПК 2026-12-19. У WSL хаб ще ніхто не запускав. Якщо якийсь крок дає не те, що очікується, **зупинись на ньому** і надішли весь текст із вікна.

Це два окремі хаби: один у Windows, другий у WSL. Вони не знають один про одного, і хаб на Mac їх поки не показує (це FB-83). Можна зробити лише одну частину.

**Що змінює встановлення:** додає хуки хаба в `~/.claude/settings.json` (перед цим робить копію), реєструє MCP-сервер `agent-hub` у Claude Code, створює теку `.agent-hub` і завдання автозапуску. Права адміністратора не потрібні. Видалення все це повертає назад.

---

## Частина 1. Windows

Звичайне вікно PowerShell, **не** «від імені адміністратора».

### 1.1. Що має бути

```powershell
git --version
node --version
claude --version
```

- Node: **26 або новіший**. Спершу перевір, чи стоїть nvm: `nvm version`.
  - **nvm є.** `winget` не використовуй: він запише Node 26 поверх версії, яку тримає nvm, і зламає `npm`. Натомість дай хабу власну версію. Вона діє лише в цьому вікні, інші проєкти не зачіпає:

    ```powershell
    nvm install 26.15.1
    $env:Path = "$env:APPDATA\nvm\v26.15.1;$env:Path"
    (Get-Command node).Source; node --version; npm.cmd --version
    ```

    Шлях має містити `nvm\v26.15.1`. Усі кроки частини 1 виконуй у цьому самому вікні; у новому спершу повтори рядок із `$env:Path`. Під час встановлення хаб запам'ятає саме цей Node, тож `nvm use` з іншою версією йому не зашкодить. Версію 26.15.1 потім не видаляй.
  - **nvm немає.** `winget install OpenJS.NodeJS.LTS`, потім відкрий нове вікно й перевір версію ще раз.
- Git: `winget install Git.Git`.
- Claude Code встановлений у Windows, і ти в ньому ввійшов в акаунт. Перевір: запусти `claude`, напиши «привіт», дочекайся відповіді, вийди.

### 1.2. Завантажити й зібрати

```powershell
mkdir $HOME\Projects -Force; cd $HOME\Projects
git clone -c core.autocrlf=false https://github.com/YakovDY/agent-hub.git
cd agent-hub
npm.cmd ci
npm.cmd run build
```

Репозиторій закритий: Git відкриє браузер для входу в GitHub. Саме `npm.cmd`, бо просте `npm` PowerShell часто блокує.

### 1.3. Подивитися план, потім встановити

```powershell
node packages\cli\bin\agent-hub.mjs install --dry-run
node packages\cli\bin\agent-hub.mjs install --yes
```

Перша команда лише показує план і нічого не змінює. Після другої **очікується** рядок `agent-hub core ... is running at http://localhost:47800`, без запиту прав адміністратора і без зайвого чорного вікна.

### 1.4. Відкрити хаб

```powershell
node packages\cli\bin\agent-hub.mjs pair
```

Відкрий у браузері адресу, яку покаже команда, і підтвердь спарування. Далі додай у хабі проєкт (повний шлях до теки, наприклад `C:\Users\...\Projects\shop`) і запусти в ньому сесію. Агент має відповісти.

### 1.5. Перевірки

| № | Що зробити | Що має бути |
|---|---|---|
| 1 | `node packages\cli\bin\agent-hub.mjs status` | версія, `store ok`, `providers claude ... on` |
| 2 | `node packages\cli\bin\agent-hub.mjs doctor` | `0 failed`; серед рядків є `PASS install.acl` і `PASS remote.listen`. Попередження (`WARN`) можливі, надішли їх |
| 3 | `icacls $HOME\.agent-hub` | рівно три записи: твій користувач, `SYSTEM`, `Administrators` |
| 4 | Не зупиняючи сесію з 1.4: `node packages\cli\bin\agent-hub.mjs restart` | хаб повертається за 10 секунд, сесія в списку й відповідає |
| 5 | Аварійне завершення, команда нижче | ядро саме запускається знову, `pid` інший |
| 6 | Вийти з облікового запису Windows, увійти, зачекати 30 секунд, відкрити http://localhost:47800 | хаб працює, чорного вікна не було |
| 7 | `Get-Content $HOME\.agent-hub\logs\service.err.log -Tail 20` | немає помилки, що повторюється |

Команда для перевірки 5:

```powershell
Stop-Process -Id (Get-Content $HOME\.agent-hub\core.lock | ConvertFrom-Json).pid -Force; Start-Sleep 20; node packages\cli\bin\agent-hub.mjs status
```

---

## Частина 2. WSL

Вікно дистрибутива (Ubuntu чи іншого). Код і проєкти тримай у файловій системі Linux (`~/Projects`), а не в `/mnt/c`: там повільно.

### 2.1. Що має бути

```bash
git --version; node --version; claude --version
```

```bash
which node claude git
```

- **Жоден шлях не має починатися з `/mnt/c`**: інакше це програма з Windows, яку WSL показує як свою.
- Node **26 або новіший**. Через nvm для Linux: `nvm install 26 && nvm use 26`. Хаб запам'ятає саме цю версію, потім її не видаляй.
  - Якщо `node` пише `libatomic.so.1: cannot open shared object file`, у дистрибутиві бракує системної бібліотеки: `sudo apt-get update && sudo apt-get install -y libatomic1` (Ubuntu, Debian).
- Claude Code встановлений у WSL окремо від Windows (`~/.local/bin/claude`), і ти ввійшов у ньому в акаунт: запусти `claude`, напиши «привіт», дочекайся відповіді.

### 2.2. Завантажити й зібрати

```bash
mkdir -p ~/Projects && cd ~/Projects
git clone https://github.com/YakovDY/agent-hub.git
cd agent-hub && npm ci && npm run build
```

Якщо Git просить пароль, передай вхід тому самому помічнику, що й у Windows, і повтори `git clone`:

```bash
git config --global credential.helper "/mnt/c/Program\ Files/Git/mingw64/bin/git-credential-manager.exe"
```

### 2.3. Задати інші порти, **до встановлення**

Хаб у Windows уже займає 47800 і 47801, а WSL ділить із ним `localhost`. Тому:

```bash
mkdir -p ~/.agent-hub && chmod 700 ~/.agent-hub
[ -e ~/.agent-hub/config.json ] || echo '{ "apiPort": 47810, "hookPort": 47811 }' > ~/.agent-hub/config.json
cat ~/.agent-hub/config.json
```

### 2.4. Встановити й відкрити

```bash
node packages/cli/bin/agent-hub.mjs install --dry-run
node packages/cli/bin/agent-hub.mjs install --yes
node packages/cli/bin/agent-hub.mjs pair
```

У плані має бути адреса з портом `47810`. Адресу від `pair` відкрий у браузері Windows. Додай проєкт і запусти сесію. Шлях вводь так, як його бачить Linux: `/home/<користувач>/projects/shop` або `~/projects/shop`, а не `\\wsl$\Ubuntu\...`. Точний шлях покаже команда `pwd` у теці проєкту.

### 2.5. Перевірки

| № | Що зробити | Що має бути |
|---|---|---|
| 1 | `node packages/cli/bin/agent-hub.mjs status` і `... doctor` | `store ok`; `0 failed` |
| 2 | Відкрити поруч http://localhost:47800 і http://localhost:47810 | два різні хаби, у кожному свої проєкти |
| 3 | У PowerShell: `wsl --shutdown`, вийти з Windows, увійти, зачекати хвилину, `wsl -- curl -s http://127.0.0.1:47810/api/meta` | рядок із `coreVersion` |
| 4 | Аварійне завершення, команда нижче | друкує `1` |

```bash
kill -9 $(node -p 'JSON.parse(require("fs").readFileSync(process.env.HOME+"/.agent-hub/core.lock")).pid'); node packages/cli/bin/agent-hub.mjs restart; sleep 15; pgrep -fc service-runner
```

`wsl --shutdown` зупиняє **всі** дистрибутиви разом з усім, що в них працює (зокрема Docker і DDEV): спершу збережи роботу.

---

## Прибрати

Windows: `node packages\cli\bin\agent-hub.mjs uninstall --yes`
WSL: `node packages/cli/bin/agent-hub.mjs uninstall --yes`

Очікується `agent-hub is uninstalled.`, налаштування Claude Code повертаються, завдання автозапуску зникає. З `--keep-data` лишається база хаба. Якщо все працює, видаляти не треба: для FB-83 обидва хаби знадобляться.

## Що надіслати

1. Номери кроків, які пройшли, і номер того, де зупинився.
2. Увесь текст із вікна на проблемному кроці.
3. Вивід `doctor` з обох хабів і останні рядки журналу: `$HOME\.agent-hub\logs\service.err.log` (Windows), `~/.agent-hub/logs/service.err.log` (WSL).

У цих текстах немає вмісту розмов, але є твоє ім'я користувача і шляхи до тек.
