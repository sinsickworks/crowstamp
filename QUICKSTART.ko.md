# Crowstamp 빠른 시작

Crowstamp는 [신식자동업(SINSICK LABS)](https://labs.sinsickworks.com/opensource/)이 개발한 오픈소스 MCP 도구입니다.

Crowstamp은 서로 다른 기계의 AI 에이전트가 변경을 직접 주고받게 합니다. 보낸 변경마다 어디까지 갔는지 기록합니다. 상대 노드에 도착했는지, 상대 에이전트가 읽었는지, 그리고 상대 에이전트가 반영했다고 또는 건너뛰었다고 **보고했는지**입니다. 연결은 두 기계 사이의 WebRTC 데이터 채널(DTLS 암호화)이고, 내용은 서버를 지나지 않습니다.

'반영'은 받는 에이전트가 스스로 한 보고입니다. Crowstamp은 파일이나 테스트 결과를 들여다보지 않으므로, 반영 기록이 작업을 실제로 했다는 독립된 증명은 아닙니다. Crowstamp이 스스로 보여 줄 수 있는 것은 어느 단계까지 기록이 있는가입니다. 도착 영수증이 아직 없는 변경, 도착했지만 읽지 않은 변경, 읽고 처리하지 않은 변경, 반영 보고가 두 번 온 변경을 가려냅니다. 영수증이 없다는 것은 영수증이 돌아오지 않았다는 뜻일 뿐, 도착하지 않았다는 증거는 아닙니다.

기존 Raven MCP의 새 이름은 **Crowstamp**입니다. 저장소는 `sinsickworks/crowstamp`, 패키지는 `@sinsickworks/crowstamp`, 명령은 `crowstamp`입니다. 이 문서는 0.5.0 기준입니다. [체험 페이지](https://sinsickworks.github.io/crowstamp/?lang=ko)에서 설치 없이 메시지 한 건의 기록을 볼 수 있습니다.

**처음이라면** `npx @sinsickworks/crowstamp@0.5.0 demo --handoff`로 작업 인계를 체험하세요. Node.js 22.13 이상에서 동작합니다. 설치한 패키지를 쓸 때는 먼저 `crowstamp --version`으로 두 기기의 버전을 확인하세요. [첫 연결](#처음-연결할-때)은 0.4.0부터, [작업 인계](#작업-인계)는 0.5.0부터 쓸 수 있습니다.

- **자동 테스트**는 한 기계에서 노드 두세 개와 MCP SDK 클라이언트를 띄웁니다. 0.3.0으로는 Windows PC와 별도 Linux 기기에서도 저장 직후 중단, 재시도, 재연결 등 8가지 경우를 두 번씩 확인했습니다.
- **실제 에이전트 인계**도 같은 두 기기에서 한 번 확인했습니다. Codex가 같은 작업을 두 번 요청했습니다. 첫 요청을 저장한 작업자가 보고 전에 종료되자 Claude Code가 시험용 원장을 조회하고 첫 요청은 반영, 두 번째 요청은 중복으로 건너뛰었다고 보고했습니다. 상세 기록은 [검증 문서](https://github.com/sinsickworks/crowstamp/blob/v0.5.0/VERIFICATION.ko.md)에 있습니다.
- 0.1.3의 [GitHub Actions](https://github.com/sinsickworks/crowstamp/actions/runs/50641589291)에서 Ubuntu, Windows, macOS(Intel과 arm64)의 Node 22와 24 검사를 통과했습니다. 당시 휴대폰 핫스팟과 집 인터넷 사이에서도 STUN으로 한 번 직접 연결했습니다. 대칭형 NAT와 공개 호스트의 릴레이는 아직 확인하지 않았습니다.

바뀐 점은 [CHANGELOG.md](CHANGELOG.md)에, 앞으로 할 일은 [ROADMAP.md](ROADMAP.md)에 있습니다.

0.3.0은 Windows(Node 22와 24), WSL Ubuntu(Node 22), 별도 Linux 기기(Node 22)에서 검증했습니다. 위 macOS 기록은 이전 버전의 결과입니다. 설치 전에 직접 시험하려면 [데모](#2-데모한-기계-약-10초)를 참조하세요.

## 1. 준비

- Node.js 22 이상과 npm. Node 22와 24에서 검증했습니다.
- WebRTC는 `node-datachannel`(libdatachannel)의 미리 빌드된 바이너리를 씁니다. Windows x64, Linux x64, macOS x64와 arm64에서 자동 테스트를 실행했습니다.

### npm에서 설치

```sh
npm install -g @sinsickworks/crowstamp
crowstamp --version
```

### GitHub에서 설치

Git이 필요합니다. 예전 이름으로 npm에 배포한 마지막 버전은 `@sinsickworks/raven@0.1.2`입니다.

```sh
npm install -g github:sinsickworks/crowstamp
crowstamp --version
```

### 소스에서 실행

개발과 테스트에 사용할 때는 저장소를 받습니다. 이때는 `crowstamp` 대신 `node bin/crowstamp.js`를 씁니다.

```sh
git clone https://github.com/sinsickworks/crowstamp.git
cd crowstamp
npm ci
node bin/crowstamp.js --version
```

### Raven에서 옮기기

1. 기존 노드를 원래 사용하던 폴더 설정으로 `raven stop` 해서 멈추고 에이전트 클라이언트를 종료합니다. **기존 폴더를 지우거나 `init`을 다시 실행하지 마세요.**
2. 위 방법으로 설치합니다. 기존 복제본을 쓰면 `git remote set-url origin https://github.com/sinsickworks/crowstamp.git`으로 원격 주소를 바꾸고 업데이트합니다. 폴더명은 그대로 둬도 됩니다.
3. 같은 노드 폴더로 `crowstamp up`을 실행합니다. 다른 터미널에서 `crowstamp status`와 `crowstamp peers`로 확인합니다. 한 폴더에서는 노드 하나만 실행합니다.
4. 아래 MCP 설정의 실행 명령이나 절대 경로를 갱신하고 클라이언트를 다시 시작합니다. 기존 설정 키 `raven`은 유지할 수 있습니다. 복제본 안의 `bin/raven.js`도 계속 작동합니다. 전역 설치는 패키지 폴더명까지 바뀝니다.
5. 확인을 마치고 예전 전역 패키지가 더 필요 없으면 `npm uninstall -g @sinsickworks/raven`으로 제거할 수 있습니다. npm의 `raven-mcp`는 다른 프로젝트입니다.

기존 키와 짝, 메시지, 판정 기록, 페어링 코드 형식과 MCP 도구 9개를 유지합니다. 0.5.0에서 `thread`와 `retry`를 추가했습니다. 양쪽 노드와 MCP 클라이언트를 모두 재시작하고 새 작업을 시작하세요.

## 2. 데모(한 기계, 약 10초)

Node.js 22 이상에서 아래 명령 한 줄로 실행할 수 있습니다. 이미 설치했다면 `crowstamp demo`를 실행하세요. 저장소에서는 `npm ci` 후 `npm run demo`로 같은 실험을 할 수 있습니다.

```sh
npx @sinsickworks/crowstamp@0.5.0 demo
```

별도 계정이나 모델 호출이 필요하지 않습니다. 첫 번째 실패는 수신함을 읽지 않은 상황을 일부러 만든 것입니다. 마지막에 `PASS`와 세 건의 처리 결과를 확인하세요.

이 기계에서 `seoul`과 `busan` 두 노드를 별도 프로세스와 별도 폴더로 띄웁니다. 실제 WebRTC로 짝을 짓고, 스크립트로 움직이는 MCP 클라이언트 두 개가 에이전트 역할을 합니다. 다음 순서로 진행됩니다.

1. `busan` 에이전트가 세션을 다시 시작한 뒤 받은편지함을 읽지 않고 일을 마쳤다고 표시합니다(버그).
2. `seoul`의 `why_not_applied`가 실패와 원인을 보여 줍니다.
3. 세션 시작 때 받은편지함을 읽도록 고치면 통과로 바뀝니다.
4. 영수증이 유실된 변경은 "대기"로 남습니다. 재시작 뒤 다시 보내지고, 받는 노드는 이미 저장한 변경의 사본을 건너뜁니다.

설치본에서는 `crowstamp demo <옵션>`, 저장소에서는 `npm run demo -- <옵션>`으로 실행합니다.
- `--json`은 최종 판정과 처리 건수를 JSON으로 출력합니다.
- `--ascii`: 기호를 ASCII로 바꿔 출력합니다.
- `--keep --dir <새 폴더>`: 두 노드의 폴더를 남겨 직접 들여다봅니다. `--dir`에는 아직 없는 폴더를 줍니다. 그 위 폴더는 있어야 합니다. 이미 있는 폴더는 거부합니다.

## 3. 두 기계에서 쓰기

### 처음 연결할 때

각 기기에서 `crowstamp setup`을 실행해 서로 다른 이름을 지정하세요. 소스에서는 `crowstamp` 대신 `node bin/crowstamp.js`를 씁니다. 기존 노드는 그대로 사용하고 꺼져 있으면 백그라운드로 시작합니다. Codex나 Claude Code에 MCP 서버를 등록할 때는 먼저 묻습니다.

```sh
# PC에서
crowstamp setup --label seoul --pair link
# 홈서버에서
crowstamp setup --label busan --pair join
```

PC에 표시된 비공개 링크를 홈서버의 입력 질문에 붙여 넣습니다. 두 창을 열어 두고 별도 채널에서 안전 번호를 대조하세요. 일치할 때만 양쪽에서 `yes`를 입력합니다. 한쪽에서만 승인하고 중단했다면 `crowstamp peers`로 확인한 뒤 필요하면 `crowstamp forget <이름>`으로 해제하세요.

링크는 최대 10분 동안 한 번만 쓸 수 있습니다. URL을 공개하거나 명령 기록에 남기지 마세요. bu-ble은 암호화된 연결 정보만 중개합니다. 접속 주소와 시각이 서비스에 보이고 방 메타데이터는 남을 수 있습니다. 첫 연결 후 자동 재연결에는 별도 릴레이가 필요합니다. bu-ble 없이 연결하려면 `--pair invite`와 `--pair accept`를 선택하세요.

PC에서 `crowstamp probe busan`을 실행하면 상대 받은편지함에 시험 메시지 한 건이 남습니다. 도착이 확인되면 종료 코드 0, 10초 동안 확인되지 않으면 2입니다. 에이전트가 읽었는지는 `crowstamp delivery`에서 확인합니다.

스크립트에서는 `--no-input --json`을 쓰고 등록할 클라이언트만 `--codex` 또는 `--claude`로 지정하세요. 다른 설정이 같은 이름을 사용 중이면 덮어쓰지 않습니다. `--no-start`는 기기를 준비만 합니다. 재부팅 뒤에는 `crowstamp setup --no-input`으로 다시 시작합니다.

일부 터미널 앱은 창을 닫으면 백그라운드 노드도 종료합니다. 새 터미널에서 `crowstamp status`를 확인하세요. 종료된 노드는 `crowstamp setup --no-input`으로 복구할 수 있습니다. 자동 시작 서비스는 아직 제공하지 않습니다.

### 수동 연결

실제 컴퓨터 두 대 사이에서 두 번 실행해 봤습니다. 확인한 것과 확인하지 않은 것은 [VERIFICATION.ko.md](https://github.com/sinsickworks/crowstamp/blob/v0.5.0/VERIFICATION.ko.md)에 있습니다.

예: 서울의 내 노트북(`seoul`)과 부산의 동료 데스크톱(`busan`).

**각 기계에서 노드 만들기와 실행**

```sh
crowstamp init --label seoul
crowstamp up
```

- `crowstamp up`은 그 터미널에서 계속 돕니다. Ctrl+C나 다른 터미널의 `crowstamp stop`으로 끝냅니다. 운영체제 서비스로 등록하는 기능은 없습니다.
- 같은 사내망이나 같은 VPN처럼 서로 직접 닿는 네트워크라면 추가 설정이 필요 없습니다.
- **서로 다른 네트워크(STUN):** 0.1.4부터 새 노드는 Cloudflare와 Google의 공개 STUN 서버를 기본으로 씁니다. 이 서버는 내 공인 주소를 알려 주는 일만 하고, 변경 내용은 거치지 않습니다. 끄려면 `--no-stun`, 다른 서버를 쓰려면 `--stun stun:<호스트>:<포트>`를 줍니다. 0.1.3까지는 `--stun`으로 직접 지정해야 합니다.
- **직접 연결이 막힌 네트워크(TURN):** 0.1.4부터 `--turn bu-ble`로 켤 수 있습니다. 기본은 꺼져 있습니다. 직접 연결할 길이 없으면 암호화된 패킷이 TURN 서버를 거치고, 서버는 내용을 읽을 수 없습니다. **양쪽 노드에서 모두** 켭니다. UDP를 막은 네트워크에서는 TURN으로도 붙지 않습니다.
- `--relay https://<릴레이>`를 주면 끊긴 뒤 자동으로 다시 붙습니다(5절).
- 노드 폴더는 기본이 `~/.raven`입니다. `--home <폴더>`나 환경 변수 `CROWSTAMP_HOME` 또는 기존 `RAVEN_HOME`으로 바꿀 수 있습니다.

**짝짓기(코드 두 개)**

1. `seoul`에서 `crowstamp invite`를 실행합니다. 출력된 초대 코드를 메신저처럼 신뢰할 수 있는 채널로 동료에게 보냅니다. 30분 동안 유효합니다.
2. `busan`에서 `crowstamp accept`를 실행하고 코드를 붙여 넣습니다. 출력된 회신 코드를 돌려보냅니다.
3. `seoul`에서 `crowstamp accept`를 실행하고 회신 코드를 붙여 넣습니다. 짝이 지어지고 연결됩니다.
4. 양쪽에서 `crowstamp peers`가 보여 주는 **안전 번호**(숫자 열 자리)를 전화나 대면으로 비교합니다. 다르면 누군가 코드를 바꿔치기한 것입니다.

코드에는 그 기계의 네트워크 주소가 들어 있습니다. 공개된 곳에 올리지 마세요. 코드는 화면에만 출력되고 디스크에 저장되지 않습니다. 코드를 인자 대신 붙여 넣기로 받기 때문에 셸 기록에도 남지 않습니다.

**다시 짝짓기와 짝 해제**

- 짝짓기가 중간에 끊겼다면 `crowstamp invite`부터 다시 합니다. 예를 들어 `seoul` 노드가 회신 코드를 받기 전에 다시 시작된 경우입니다. 이미 짝인 노드와 다시 짝을 지으면 새 연결 시도로 처리합니다.
- `crowstamp forget busan`은 이 노드에서만 짝을 풉니다.
  - `busan`이 보내는 코드는 거부합니다.
  - `busan`과 주고받은 변경은 에이전트와 판정에서 숨깁니다.
  - 기록은 지우지 않습니다. 같은 노드와 다시 짝을 지으면 돌아옵니다.
  - 상대 노드는 짝을 그대로 두고 계속 다시 연결하려 합니다. 상대 쪽에서도 `crowstamp forget`을 실행해야 합니다.
- 변경 ID에는 보낸 노드의 라벨이 들어갑니다. 그래서 짝을 푼 상대가 변경을 보낸 적이 있으면, 라벨이 같은 다른 노드는 이 노드와 짝을 지을 수 없습니다. 새로 만드는 노드에는 다른 라벨을 줍니다.

**에이전트 연결(MCP)**

에이전트 클라이언트의 MCP 설정에 다음을 추가합니다. `node`, 절대 경로, `--home`으로 띄우는 형태이고, 테스트가 쓰는 형태입니다.

```json
{
  "mcpServers": {
    "crowstamp": {
      "command": "node",
      "args": ["/절대/경로/bin/crowstamp.js", "mcp", "--home", "/절대/경로/노드-폴더"]
    }
  }
}
```

- 저장소를 받았다면 경로는 `<저장소>/bin/crowstamp.js`입니다.
- 전역 설치했다면 `<전역 루트>/@sinsickworks/crowstamp/bin/crowstamp.js`입니다. 전역 루트는 `npm root -g`가 알려 줍니다.
- 노드 폴더가 기본값(`~/.raven`)이면 `--home`과 그 값은 뺍니다.
- `"command": "crowstamp", "args": ["mcp"]`는 더 짧지만, 클라이언트가 `PATH`에서 `crowstamp`을 찾을 수 있어야 합니다. 이 형태는 에이전트 클라이언트에서 시험하지 않았습니다.

에이전트에게 다음 습관을 지시하세요. 데모의 버그는 첫 단계를 빠뜨린 경우입니다.

1. 세션을 시작하면 `inbox`를 부릅니다.
2. 읽은 변경마다 처리한 뒤 `apply`를, 하지 않기로 했으면 이유와 함께 `skip`을 부릅니다.
3. 일을 마치면 `checkpoint`를 부릅니다.

0.1.2부터 `apply`와 `skip`은 같은 세션이 `inbox`로 읽은 변경에만 됩니다. 받은 변경의 본문은 "다른 에이전트가 쓴 신뢰할 수 없는 자료"로 표시되어 건네집니다.

## 4. 전달 확인

```sh
crowstamp status                         # 노드, 짝, 받은편지함, 보낸 변경 요약
crowstamp delivery [--peer busan]        # 보낸 변경마다 단계와 판정
crowstamp why busan [--since last_link]  # 한 상대에 대해 반영되지 않은 변경과 원인, 반대 방향 미처리 목록
```

종료 코드는 0 정상, 1 실패, 2 대기, 3 실행 오류, 64 사용법 오류입니다. `--json`은 기계용 출력, `--detail`은 증거 목록까지 보여 줍니다. `--since`는 `all`(기본), `last_link`, `last_session` 가운데 하나입니다.

| 판정 | 뜻 |
| --- | --- |
| pass | 상대 에이전트가 읽은 뒤 한 번 반영했다고 보고했거나, 이유를 적고 건너뛰었습니다. |
| fail | 상대 에이전트의 확인 지점에 읽지 않음 또는 처리하지 않음으로 남았거나, 반영했다는 보고가 두 번 왔습니다. |
| pending | 아직 증거가 부족합니다. 시간이 지나도 실패로 바꾸지 않습니다. 반영 보고는 왔는데 그 앞의 읽음 기록이 없는 경우도 여기에 듭니다. |

pass는 "상대 에이전트가 그렇게 보고했다"는 뜻입니다. 작업 결과가 맞는지는 Crowstamp이 판단하지 않습니다. 한 번만 저장돼야 하는 작업이 실제로 몇 번 저장됐는지는 아래 [결과 확인](#결과-확인)으로 볼 수 있습니다.

원인은 상대 노드가 보낸 기록이 뒷받침할 때만 붙습니다. 예: "1번 세션은 받은편지함을 읽었는데 2번 세션은 읽지 않았다". 도착 영수증이 없다는 사실만으로 "전송 실패"라고 하지 않습니다.

### 작업 인계

`crowstamp demo --handoff`는 로컬에서 두 노드와 SQLite를 사용합니다. 첫 세션에서 카운터를 올린 뒤 보고 전에 중단합니다. 다음 세션은 원장을 먼저 조회하고 원본에 반영을 보고한 뒤 중복 요청을 건너뜁니다. 마지막으로 원장을 다시 읽어 카운터가 1인지 확인합니다.

실제로 PC와 홈서버에서 쓸 때는 서로 다른 이름으로 짝을 맺고 양쪽에서 에이전트를 실행하세요. 메시지가 도착해도 에이전트가 저절로 실행되지는 않습니다.

1. PC 에이전트가 `send({to:"busan", kind:"task", text:"빌드 결과 확인"})`을 호출합니다. 첫 요청 ID(예를 들어 `seoul#1`)가 작업 ID입니다.
2. 홈서버 에이전트가 `inbox`로 요청을 읽습니다. 이전 세션이 읽고 보고를 남기지 않았다면 `resumed`가 표시됩니다. `resumed` 또는 `retryOf`가 있으면 같은 일이 이미 처리됐는지 대상 저장소부터 확인하세요.
3. 처리한 쪽은 `apply({id:"seoul#1", artifact:{run:"ci-42", tests:"passed"}})`로 결과를 보고할 수 있습니다. 중복이라면 `skip`을 쓰고 사유에 `duplicate`를 적습니다. 답장은 `send({to:"seoul", replyTo:"seoul#1", text:"빌드 확인 완료"})`로 보냅니다.
4. PC 에이전트는 `inbox`로 답장을 읽고 처리합니다. 양쪽 모두 세션이 끝나기 전에 `checkpoint`를 호출하세요.

```sh
crowstamp thread
crowstamp thread seoul#1 --json
crowstamp result --task seoul#1
crowstamp result --task seoul#1 --observed observed.json --source orders-db
```

`thread`는 ID를 생략하면 최근 메시지가 있는 작업부터 보여 줍니다. `open`은 반영·건너뜀 처리가 확인되지 않았거나 이상이 있는 메시지 수입니다. 요청, 재시도, 답장 중 어느 ID를 넣어도 같은 작업의 기록이 나옵니다. 본문은 보여 주지 않고 읽음 처리도 하지 않습니다. 다음 페이지는 `next` 값을 `--offset`에 넣어 확인합니다. MCP에서도 `thread({})`와 `thread({id:"seoul#1"})`를 씁니다.

**새 시도가 필요할 때만** `crowstamp retry seoul#1` 또는 MCP `retry({id:"seoul#1"})`를 쓰세요. 같은 상대에게 같은 내용으로 새 요청을 보냅니다. 첫 요청을 포함해 최대 16회입니다. 연결이 복구되면서 같은 메시지 ID로 다시 전송되는 경우는 시도 횟수가 늘지 않습니다. 같은 문장을 새로 쓰거나 `refs`만 추가해도 기존 작업에 합쳐지지 않습니다.

도착 영수증을 받지 못한 요청이 있으면 `retry`가 새 요청을 거부합니다. 먼저 `delivery`와 연결을 확인하세요. `heldByOtherSession`에 다른 세션이 읽은 요청이 나오면 그 세션과 처리 여부를 확인하세요. 이 표시는 동시 실행을 막지 않습니다. 실제 중복 방지에는 대상 저장소의 작업 키와 트랜잭션이 필요합니다.

`delivery`의 종료 코드 0은 전달 상태에 관한 판정입니다. 사유가 있어 건너뛴 경우나 테스트 실패를 보고한 경우도 포함합니다. `thread`의 `skipped`와 `failedTests`를 확인하고, 해당 작업에서 건너뛴 이유와 실행 결과를 확인하세요.

`artifact`에는 전체 Git 커밋 ID(소문자 16진수 40자 또는 64자), 실행 ID(`run`) 중 하나 이상을 적습니다. `tests`에는 실행 ID와 함께 `passed` 또는 `failed`를 적습니다. 영수증과 기록에 남는 값이므로 비밀 정보를 넣지 마세요. 세 필드가 모두 있다면 `artifact` 객체만 `report.json`으로 저장하고 [검증 예제](examples/verify-handoff.js)를 실행할 수 있습니다.

```sh
node examples/verify-handoff.js --repo ./checkout --report report.json --record ../trusted-run.json --require-head
```

`--record`에는 직접 신뢰하는 CI에서 따로 받은 `crowstamp.test-record/1` 파일을 지정하세요. 저장소 밖에 두어야 합니다. 예제는 해당 커밋이 로컬에 있는지와 동일한 실행의 기록이 보고와 일치하는지를 확인합니다. `--require-head`는 HEAD도 비교합니다. 테스트를 재실행하지 않으며, 기록을 작성한 주체나 작업 폴더의 수정 사항까지 확인하지는 못합니다.

### 결과 확인

에이전트가 반영을 한 번 보고해도 실제 저장은 0번일 수도, 2번일 수도 있습니다. 저장한 직후 보고하기 전에 멈추면 다음 세션이 같은 일을 다시 하기 때문입니다. 같은 요청을 새 변경으로 다시 보내면 전달은 둘 다 pass인데 저장은 두 번 될 수 있습니다. `crowstamp result`는 받는 쪽 저장소를 관측한 파일과 대조해 이런 경우를 가려냅니다.

먼저 예제로 볼 수 있습니다. 임시 노드 두 개와 SQLite 파일을 만들고, 저장과 보고 사이에 작업자를 강제로 종료합니다. 중복을 막은 경우와 막지 않은 경우를 나란히 보여 줍니다. Node.js 22.13 이상이 필요합니다.

```sh
node examples/result-restart.js                                         # 저장소에서
node node_modules/@sinsickworks/crowstamp/examples/result-restart.js    # 패키지를 설치한 프로젝트에서
```

추적 중인 작업에는 `result --task seoul#1`을 씁니다. 저장소의 `operation`은 첫 요청 ID, 각 `attempt`는 해당 요청 ID여야 합니다. 답장은 시도 횟수에서 제외합니다. 별도 작업 이름으로 관리한다면 다음처럼 모든 요청 ID를 직접 지정하세요. 소스에서는 `node bin/crowstamp.js result`를 씁니다.

```sh
crowstamp result seoul#5 seoul#6 --operation invoice-5                             # 어느 기간을 관측해야 하는지 표시
crowstamp result seoul#5 seoul#6 --operation invoice-5 --observed observed.json    # 관측 파일과 대조
```

| 결과 | 뜻 |
| --- | --- |
| `committed-once` (종료 코드 0) | 저장이 1건입니다. 적은 변경이 모두 결과를 보고했고, 관측 기간이 그 전체를 덮습니다. |
| `not-committed` (1) | 같은 조건에서 저장이 0건입니다. |
| `committed-more-than-once` (1) | 적은 변경의 서로 다른 저장이 2건 이상입니다. 관측이 끝나지 않았어도 확정합니다. |
| `not-established` (2) | 아직 단정할 수 없습니다. 보고가 남은 변경, 짧거나 끝나지 않은 관측 기간, 어느 변경의 것인지 모르는 저장 등 이유를 함께 표시합니다. |
| 오류 (3) | 파일이 손상됐거나 앞뒤가 맞지 않거나, 수신자·작업·원본·리비전이 다릅니다. |

- **한 번 저장되는 것이 정답인 작업에만 쓰세요.** 모두 일부러 건너뛰어 0건이 맞는 작업에는 맞지 않습니다.
- **관측 파일은 직접 준비합니다.** Crowstamp은 저장소에 접속하지 않습니다. `examples/observe-sqlite.js`를 복사해 쓰는 저장소에 맞게 고치세요. 형식과 규칙은 [README](README.md#check-a-result)와 [TECHNICAL.ko.md](TECHNICAL.ko.md)에 있습니다.
- **마지막 보고를 받은 뒤 새로 관측하세요.** `--json`의 `required.to`가 가리키는 시각까지 기다린 뒤 파일을 만듭니다. 시계가 뒤로 갔는데 두 노드의 기록에 흔적이 없으면 이전 파일도 최신 기록처럼 보일 수 있습니다. `pending`이면 먼저 `unresolved`의 이유와 저장소의 실제 기록을 확인하세요. 재전송하면 중복될 수 있습니다.
- **작업자가 할 일이 있습니다.** 작업 이름과 처리 중인 변경 ID를 결과와 같은 트랜잭션에 기록해야 합니다.
- **통과의 뜻은 좁습니다.** 이 파일이 관측한 저장소와 기간에 저장이 1건 있었다는 뜻입니다. 작업이 옳다거나, 나중에 다시 저장되지 않는다거나, 빠뜨린 변경이 없다는 뜻은 아닙니다.

## 5. 다시 연결하기

- **릴레이가 없을 때:** `crowstamp connect busan`으로 제안 코드를 만들어 보냅니다. 상대가 `crowstamp accept`로 응답 코드를 돌려주면 그 코드를 `crowstamp accept`합니다. 그동안 보내지 못한 변경은 연결되는 즉시 나갑니다.
- **릴레이가 있을 때:** 두 노드가 같은 릴레이를 쓰면 저절로 다시 붙습니다. 릴레이를 거치는 것은 상대의 공개 키로 봉인하고 내 키로 서명한 연결 제안뿐입니다. 릴레이는 그 내용도, 변경 내용도 볼 수 없습니다. 다만 어떤 노드 ID가 언제 접속했는지와 접속 IP는 압니다.
- **릴레이 띄우기:** 릴레이는 직접 띄웁니다. 이 프로젝트가 운영하는 공개 릴레이는 없습니다. `crowstamp relay --port 8787`로 띄우고, 다른 기계가 쓰게 하려면 TLS 리버스 프록시 뒤에 두고 `https://` 주소를 씁니다. 평문 `http://`는 이 기계(`localhost`, `127.0.0.1`)에만 허용됩니다.
- **설정 바꾸기:** `crowstamp config --relay <주소>`나 `crowstamp config --stun <주소>`로 바꾼 뒤 노드를 다시 시작합니다. `--no-relay`, `--no-stun`, `--no-turn`은 설정을 지웁니다. 버전을 올려도 이미 만든 노드의 설정은 그대로입니다. 기본 STUN 서버를 쓰려면 `crowstamp config --stun default`를 실행합니다.

### 연결 진단과 자동 복구 (0.2.0부터)

노드를 실행한 터미널은 그대로 두고 다른 터미널에서 진단합니다. 노드를 시작할 때 `--home`을 지정했다면 진단에도 같은 폴더를 지정하세요. 소스에서 실행할 때는 `node bin/crowstamp.js doctor`를 씁니다.

```sh
crowstamp doctor
crowstamp doctor --json
```

| 표시 | 확인할 일 |
| --- | --- |
| `pass` (종료 코드 0) | CLI와 노드의 버전이 같고 연결 점검을 통과했습니다. 아직 짝이 없는 노드도 통과할 수 있습니다. 메시지별 전달 결과는 `crowstamp delivery`로 확인하세요. |
| `pending` (2) | 노드가 응답했지만 버전, 릴레이 또는 상대 연결을 확인해야 합니다. 0.1.5 노드는 버전이 `unknown`으로 표시됩니다. 업그레이드할 때는 기존 노드를 정지한 후 같은 폴더에서 새 CLI로 `crowstamp up`을 실행하세요. |
| `error` (3) | 노드에 진단을 요청할 수 없습니다. `no-node`면 지정한 폴더를, `not-running`이면 노드 실행 여부를 확인하세요. |
| `waiting-for-hello` | 채널을 열고 상대의 준비 신호를 기다립니다. 10초 동안 신호가 오지 않으면 `hello-timeout`이 기록됩니다. |
| `backoff` | 다음 릴레이 연결 시각까지 기다리는 중입니다. 상대가 먼저 연결하면 바로 복구될 수 있습니다. |
| `paused` 또는 릴레이 없이 `down` | 두 노드가 실행 중인지 확인한 뒤 `crowstamp connect busan`처럼 상대 이름을 넣어 코드를 교환하세요. |

릴레이가 있으면 노드는 상대별로 실패 후 1, 2, 4, 8, 16, 32초를 기다린 뒤 재시도합니다. 이후에는 최대 60초씩 기다립니다. 수동 연결에 성공하거나 연결이 60초 이상 유지되면 대기 시간을 초기화합니다. 프레임 순서 오류가 발생하면 기존대로 자동 복구를 세 번까지 시도합니다.

릴레이가 응답하지 않아도 이미 열린 직접 연결은 작동할 수 있습니다. 복구 후에도 마지막 실패 기록은 남습니다. 현재 상태와 마지막 연결 시각을 함께 보세요. 출력에는 노드 이름과 시각이 나오며 주소, 폴더 경로, 키, 코드, 안전 번호, 메시지 본문은 제외합니다.

## 6. 라이브러리로 쓰기

```js
import { connectControl, EXIT } from '@sinsickworks/crowstamp';
```

예제는 `examples/`에 있습니다. 저장소에서는 `examples/`, 설치한 패키지에서는 `node_modules/@sinsickworks/crowstamp/examples/`입니다.

- `scripted-agent.js --home <노드 폴더> [--once]`: 언어 모델이 아닌 프로그램이 에이전트 역할을 합니다.
- `delivery-gate.js --peer <상대> [--home <노드 폴더>]`: 판정을 종료 코드로 돌려주어 스크립트의 관문으로 씁니다.
- `result-restart.js [--json]`는 실제 노드 두 개와 SQLite로 [결과 확인](#결과-확인)의 일곱 가지 경우를 실행합니다.
- `observe-sqlite.js --db <파일> --operation <작업>`은 위 예제가 쓰는 관측기입니다.

`CrowstampNode`, `createRelay`, `judge`, `whyNotApplied`도 가져다 쓸 수 있습니다. 0.3.0부터 `parseObservation`, `judgeResult`, `formatResult`도 제공합니다. 0.5.0의 `checkTask`와 `checkAfterReports`는 신뢰하는 관측기가 새로 조회한 결과를 검사합니다. [호출 예제](src/handoff-demo.js)를 참조하세요.

## 7. 문제 해결

| 증상 | 확인할 것 |
| --- | --- |
| `Not connected to busan yet` | 두 노드가 모두 `crowstamp up` 상태인지, 서로 닿는 네트워크인지, 다른 네트워크라면 STUN이 켜져 있는지 확인합니다(`crowstamp status`). 그래도 안 되면 양쪽에서 `crowstamp config --turn bu-ble`을 실행하고, 노드를 다시 시작한 뒤 다시 연결합니다. 0.1.3까지는 응답 코드를 만든 지 약 30초가 지나 붙여 넣으면 붙지 않았습니다. 응답 코드를 만드는 쪽의 버전을 올리면 해결됩니다. Windows에서 처음 실행할 때 방화벽 허용 창이 뜨면, 다른 기계에서 들어오는 연결을 받을 수 있도록 허용해야 합니다. |
| `link opening`, `The link to busan is opening`(0.1.3부터) | 연결은 됐고, 상대 노드가 받을 준비가 됐다고 알리기를 기다리는 중입니다. 그동안 보낸 변경은 저장되어 있다가 알림이 오면 저절로 나갑니다. 10초 안에 알림이 없으면 연결을 닫고 `link down`이 됩니다. 그 뒤에는 바로 위 줄처럼 확인합니다. |
| `order checked`, `legacy frames` | 양쪽이 0.1.5 이상이면 연결마다 프레임 순서를 확인합니다. 구버전과 연결하면 기존 형식으로 통신합니다. 양쪽을 모두 올리면 순서 검사를 쓸 수 있습니다. |
| `retry paused` | 순서 오류가 발생한 뒤 릴레이를 통한 자동 복구 시도 세 번을 모두 썼습니다. `crowstamp connect <상대 이름>`으로 새 코드를 만들어 교환하세요. 기존 노드 폴더는 유지합니다. |
| `The Crowstamp node is not running` | 그 폴더의 노드를 `crowstamp up`으로 실행합니다. |
| `This code has expired` | 초대는 30분, 재연결 제안은 10분 동안 유효합니다. 새 코드를 받습니다. |
| 이름 충돌(`also called`, `A different peer is already called`) | 두 노드의 라벨이 같거나, 다른 짝이 이미 그 라벨을 씁니다. 한쪽을 다른 라벨로 새로 만듭니다. 이미 짝인 노드와 다시 짝을 짓는 것은 허용됩니다. |
| `This reply does not answer an invite that this node still has open` | 초대가 이미 쓰였거나, 만료됐거나, 초대한 노드가 그사이 다시 시작됐습니다. `crowstamp invite`부터 다시 합니다. 상대가 이미 짝으로 기록했어도 다시 짝을 지을 수 있습니다. |
| `keeps changes from a different node that was also called` | 짝을 푼 노드가 같은 라벨로 보낸 변경이 이 노드에 남아 있습니다. 새 노드는 다른 라벨로, 새 폴더에 다시 만들어야 합니다(`crowstamp init --label <이름>`). |
| `Read the change through inbox in this session before reporting an outcome` | 에이전트가 이 세션에서 `inbox`로 읽지 않은 변경에 `apply`나 `skip`을 불렀습니다. 세션을 시작할 때 `inbox`부터 부르게 합니다. |
| `could not prove that it is this Crowstamp node` | 노드의 제어 연결 이름에서 답한 것이 이 노드라는 것을 증명하지 못했습니다. 다른 프로그램이 그 이름을 차지했거나, 노드가 다른 폴더에서 또는 0.1.0으로 실행 중입니다. 비밀은 보내지 않았습니다. 그 프로세스를 끝내고 `crowstamp up`으로 다시 띄웁니다. |
| `did not finish within 5 seconds` | 노드가 바빠서 답하지 못했거나, 다른 프로그램이 그 자리에서 답하지 않고 있습니다. 비밀은 보내지 않았습니다. 다시 해 보고, 계속되면 노드 프로세스와 그 자리를 차지했을 수 있는 프로그램을 끝낸 뒤 `crowstamp up`으로 다시 띄웁니다. |
| 0.1.0에서 올린 뒤 `could not prove` 또는 `A Raven node is already running for this home` | 0.1.0 노드가 아직 돌고 있습니다. 새 버전의 `raven stop`으로는 멈출 수 없습니다. `raven up`을 실행한 터미널에서 Ctrl+C로 끝내거나 그 프로세스를 끝낸 뒤 다시 `raven up`합니다. 올리기 전에 `raven stop`으로 멈추면 이 문제가 생기지 않습니다. 에이전트 클라이언트가 이미 띄운 0.1.0 `raven mcp`는 `refused this agent`라고 알리므로 에이전트 클라이언트도 다시 시작합니다. |
| macOS·Linux에서 0.1.2로 올린 뒤, 노드가 돌고 있는데 `The Raven node is not running` | 이전 버전 노드는 제어 소켓을 자기 임시 폴더(`TMPDIR`)에 두었고, 0.1.2는 `/tmp`에서 찾습니다. 이전 노드가 아직 돌고 있으면 새 명령은 그 노드를 찾지 못합니다. `raven up`을 다시 실행하지 말고, 이전 노드를 띄운 터미널에서 Ctrl+C로 끝내거나 그 프로세스를 끝낸 뒤 `raven up`합니다. 올리기 전에, 노드를 띄운 그 환경에서 `raven stop`으로 멈추면 이 문제가 생기지 않습니다. Windows는 해당하지 않습니다. |
| 버전을 올린 뒤 동작이 이상함 | CLI, MCP 어댑터, 노드는 같은 버전이어야 합니다. `crowstamp stop`으로 노드를 멈추고, 설치한 뒤 `crowstamp up`과 에이전트 클라이언트를 다시 시작합니다. |
| 판정이 계속 pending | `crowstamp why <상대> --detail`로 어느 단계에서 멈췄는지 봅니다. 상대 에이전트가 `inbox`, `apply`, `checkpoint`를 부르는지 확인합니다. |
