# Встановлення Tinkercad Upgrade за допомогою агента

Репозиторій https://github.com/matasuniversity/tinkercad-upgrade-for-matas-kids

## Запит на новому комп’ютері

> Встанови Tinkercad Upgrade for Matas Kids з https://github.com/matasuniversity/tinkercad-upgrade-for-matas-kids за INSTALL.md для поточного агента. Налаштуй MCP глобально, підготуй розширення Chrome і покажи точну папку для завантаження. Перевір circuits_list_projects без змін у проєктах.

## Запит в OpenCode, коли все вже працює в Codex

> Підключи до OpenCode наявний локальний MCP tinkercad-circuits із Codex. Виконай другий сценарій з https://github.com/matasuniversity/tinkercad-upgrade-for-matas-kids/blob/main/INSTALL.md. Знайди шлях через codex mcp get tinkercad-circuits --json. Використай той самий сервер. Залиш розширення Chrome, налаштування Codex, інші MCP та схеми без змін. Перевір circuits_list_projects з OpenCode.

## Інструкція агенту

Виконуй тільки обраний сценарій. Працюй локально на комп’ютері з Chrome. Потрібен Node.js 22 або новіший. Сервер запускається через stdio, залежностей npm немає. Порт 47321 використовує розширення. Поле URL віддаленого MCP для нього не підходить.

### 1. Новий комп’ютер

1. Перевір наявну реєстрацію та файл ~/.matas-tinkercad/install.json. Якщо сервер уже є, переходь до сценарію 2.
2. Перевір node --version. За потреби встанови Node.js LTS з офіційного джерела. Вибери постійну доступну користувачу папку. Приклад у PowerShell:

~~~powershell
$root = Join-Path $HOME 'MATAS/tinkercad-upgrade-for-matas-kids'
git clone https://github.com/matasuniversity/tinkercad-upgrade-for-matas-kids.git $root
Set-Location $root
node --test tests/*.test.cjs
~~~

За відсутності Git можна розпакувати ZIP гілки main у постійну папку. Збережи весь репозиторій. Перевір назву пакета та шлях до mcp-server/index.cjs. Прочитай tools/setup.ps1 перед запуском.

3. Вибери один клієнт за запитом. Для Codex виконай `./tools/setup.ps1 -Client codex`, для OpenCode v2 виконай `./tools/setup.ps1 -Client opencode`. Ключ -Check лише показує виявлені шляхи. Для іншого клієнта дивись нижче.
4. Покажи користувачу абсолютний шлях до extension. У chrome://extensions увімкнути режим розробника, натиснути «Завантажити розпаковане розширення», вибрати саме цю папку. Оновити вкладку збереженої схеми Circuits. Цей крок може потребувати дій користувача.
5. Виконай перевірку в кінці інструкції.

### 2. Другий агент на тому самому комп’ютері

Знайди вже встановлений сервер. У PowerShell:

~~~powershell
$transport = (codex mcp get tinkercad-circuits --json | ConvertFrom-Json).transport
$server = $transport.args[0]
$root = Split-Path (Split-Path $server)
Set-Location -LiteralPath $root
~~~

Переконайся, що це потрібний пакет, файл існує, а команда запускає Node.js 22+. Якщо codex відсутній у PATH, перевір ~/.matas-tinkercad/install.json або лише секцію [mcp_servers.tinkercad-circuits] у конфігурації Codex. Не виводь решту конфігурації чи секрети. Коли Node.js з комплекту Codex недоступний іншому клієнту, використай системний Node.js 22+.

Збережи чинний профіль Codex і папку Chrome. Не клонуй другу копію. Якщо в папці є mcp-server/shared.cjs, два клієнти можуть працювати разом. За відсутності цього файла старий сервер обслуговує один клієнт одночасно. Для оновлення узгодь зміну існуючої інсталяції, збережи локальні правки й перезапусти старі процеси MCP. Не зупиняй чужі процеси на зайнятому порту.

Перевір, чи вже є такий запис у цільовому профілі. Якщо шляхи збігаються, переходь до перевірки. Якщо запис вказує на інший продукт, не перезаписуй його. В інших випадках для OpenCode v2:

~~~powershell
./tools/setup.ps1 -Client opencode -Check
./tools/setup.ps1 -Client opencode
~~~

Скрипт знаходить також Windows Desktop CLI у %LOCALAPPDATA%/Programs/ai.opencode.desktop/opencode-cli.exe. Якщо PowerShell недоступний, виконай еквівалентну команду з абсолютними шляхами, кожен аргумент окремо:

~~~sh
opencode mcp add tinkercad-circuits --global -- "/absolute/path/to/node" "/absolute/path/to/mcp-server/index.cjs"
~~~

Для Codex еквівалентна команда — `codex mcp add tinkercad-circuits -- "/absolute/path/to/node" "/absolute/path/to/mcp-server/index.cjs"`.

### Формати інших клієнтів

Перевір версію та документацію клієнта. У [OpenCode v2](https://opencode.ai/docs/mcp-servers/) локальний запис міститься в mcp.servers, у v1 безпосередньо в mcp. Значення запису для tinkercad-circuits має вигляд `{"type":"local","command":["/absolute/path/to/node","/absolute/path/to/mcp-server/index.cjs"]}`. Для клієнтів з mcpServers дивись [README](README.md). Зберігай наявні ключі, коментарі JSONC та інші сервери.

### Перевірка без редагування схем

1. Перевір реєстрацію через codex mcp get tinkercad-circuits або opencode mcp list. За потреби відкрий новий сеанс цільового агента. Якщо OpenCode не бачить запису, звір профіль, версію, opencode debug paths config та джерело налаштувань через opencode debug config. Не публікуй конфігурацію.
2. Виклич circuits_list_projects у цільовому агенті. Перевір extensionConnected, projects і reloadTabs. Порожній список за extensionConnected=true можливий, коли редактор ще не відкритий. Якщо він відкритий, звір назву проєкту і tabId. Не змінюй схему для тесту.
3. Команда `node tools/circuits.cjs` з кореня перевіряє сервер і Chrome окремо. Якщо вона працює, але цільовий клієнт не бачить інструментів, повідом про непідтверджене підключення клієнта. Не оголошуй успіх лише на підставі запису в конфігурації.
