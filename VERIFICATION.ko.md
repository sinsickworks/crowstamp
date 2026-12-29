# Crowstamp 검증 기록

이전 이름은 Raven MCP다. 당시 버전의 명령과 패키지 이름은 기록에 그대로 남겼다.

버전마다 무엇을 어떻게 돌렸는지 날짜와 함께 남긴다. 최근 기록이 위에 있다. 시각은 한국 시간(KST)이다.

기록은 두 가지로 나누어 적는다. **자동 테스트**는 정해진 대로 움직이는 스크립트가 에이전트 자리를 맡아 되풀이할 수 있는 실행이다. **실제 에이전트 클라이언트 실행**은 언어 모델이 움직이는 클라이언트가 도구를 부른 실행이고, 있었던 일의 기록일 뿐 되풀이를 보장하지 않는다. 한쪽이 다른 쪽을 대신하지 않는다.

## 0.3.0 배포본을 두 기기에서 확인한 기록 (2026-12-29)

Windows PC의 `seoul`(Node 24.22.2)과 Linux x64의 `busan`(Node 22.22.3)에 각각 별도 폴더를 만들었다. 보관한 배포 파일과 npm에서 받은 파일의 SHA-256이 모두 `55996ce1853db8fd5cf2f38dd1d49162c22f9d4f168bf7d9f0ecdff8b7c01162`였다. 양쪽에서 `npm install --prefix . --no-save --no-audit --no-fund ./release.tgz`로 설치했다. Windows에서는 오프라인 캐시를 썼다. Linux에서는 캐시에 MCP 클라이언트가 없어 오프라인 설치가 실패했고, 누락된 의존성을 내려받아 설치했다.

실행마다 새 노드 두 개와 합성 SQLite 원장을 만들었다. 스크립트가 비공개 제어 연결로 짝짓기 코드를 교환하고 안전 번호를 대조했다. 수신 측이 확인한 WebRTC 후보 쌍은 양쪽 모두 사설 주소의 `host`였고 전송은 UDP였다. STUN, TURN, 릴레이는 껐다. 실제 시스템 시계나 네트워크 설정은 바꾸지 않았다.

### 자동 테스트 두 차례 (22시 34분, 22시 38분)

MCP SDK 클라이언트가 요청을 보내고 받았다. 수신 측 작업자는 같은 트랜잭션에서 잔액을 10 줄이고 원장에 한 줄을 썼다. 중단 조건에서는 커밋 직후 보고 전에 작업자 프로세스에 `SIGKILL`을 보냈다. 중복 방지를 켠 경우에만 트랜잭션 안에서 같은 작업 키가 있는지 먼저 확인했다.

| 조건 | 최종 전달 기록 | 커밋 수 | 작업 판정 |
| --- | --- | ---: | --- |
| 롤백 뒤 완료 보고 | applied | 0 | not-committed |
| 정상 처리 | applied | 1 | committed-once |
| 중단 뒤 수신 노드 재시작, 재연결, 같은 변경 재처리 | applied | 2 | committed-more-than-once |
| 중단 뒤 같은 변경 재처리, 중복 방지 | applied | 1 | committed-once |
| 새 변경 ID로 같은 작업 재요청 | applied, applied | 2 | committed-more-than-once |
| 같은 재요청, 중복 방지 | applied, skipped | 1 | committed-once |
| 수신 노드 정지 중 전송, 재연결 후 처리 | applied | 1 | committed-once |
| 커밋 뒤 중단, 후속 처리 없음 | arrived-awaiting-read | 1 | not-established |

두 번 모두 변경 10개, 원장 9건, 잔액 1,000 → 910이었다. 중간 판정까지 실행당 15개가 일치했다. 재전송 전의 관측은 재전송이 진행 중이면 `attempt-open`, 최종 보고 직후 다시 쓰면 `window-ends-early`로 보류됐다. 수신 노드를 정지하고 송신 노드만 재시작한 뒤에도 저장해 둔 관측에서 중복 2건이 확인됐다. 여기서 연결을 끊은 방법은 테스트 노드 정지였다. 패킷 손실이나 회선 전환은 시험하지 않았다.

### 실제 Codex와 Claude Code 인계 한 차례 (22시 37분)

첫 시도에서 Codex의 `inbox`는 성공했으나 `send`가 실패했다. 변경은 기록되지 않았다. 다음 실행은 새로운 노드에서 Codex CLI 0.180.0의 해당 세션에만 `inbox`, `send`, `checkpoint`를 명시적으로 허용했다.

1. Windows에서 `codex exec`가 같은 합성 작업을 두 번 보냈다. 두 번째 변경은 첫 번째 변경을 참조했다.
2. Linux에서 스크립트로 움직이는 작업자가 첫 요청을 커밋한 직후 종료됐다. 두 시도 모두 보고가 없어, 커밋이 1건 보여도 `not-established`였다.
3. Claude Code 2.1.358(`claude -p`, `claude-opus-5-6`)가 `inbox`를 열고 별도 시험용 읽기 전용 MCP 도구로 SQLite 원장을 조회했다. 첫 요청에 `apply`, 두 번째 요청에 `skip`을 호출하고 `checkpoint`로 마쳤다. 원장을 보고 중복이면 건너뛰라는 조건을 프롬프트로 주었고, Claude Code에는 결제나 DB 쓰기 도구를 주지 않았다.
4. 원장은 여전히 1건, 잔액은 990이었다. 송신 측에서 두 변경을 모두 지정한 `crowstamp result`가 `committed-once`로 바뀌었다. 이 실행에서 종료한 프로세스는 첫 작업자였다. 모델의 자율적인 복구 능력이나 중복 방지 성능을 측정한 실험은 아니다.

### 0.4.0 후보 실험 두 차례 (22시 41분, 22시 43분)

[실험 코드](scripts/after-reports.js)는 소스에서만 실행한다. 두 기기의 노드와 CLI는 0.3.0을 유지했다. 실험 코드는 모든 시도의 보고를 받은 뒤 한 번의 조회에 쓸 요청값을 만들었다. 수신 측은 요청을 받고 `examples/observe-sqlite.js`를 새 프로세스로 실행했다. 송신 측은 응답을 받은 뒤 시도 목록과 보고를 다시 확인했다. 처리 중인 시도가 있으면 요청값 없이 중복 여부만 확인했다.

- **예전 파일 재사용** 실험에서 재전송 전 파일을 그대로 주면 0.3.0도 보류했다. 그 파일의 `window.to`에만 30초를 더해 관측기 시계가 앞선 상황을 모사하자 실제 2건을 1건으로, 실제 1건을 0건으로 확정했다. 실험 코드는 이전 요청의 응답을 모두 보류했고 새로 읽은 결과에서 각각 2건과 1건을 확인했다.
- **한계 확인**을 위해 과거 파일에 이번 요청값을 붙여 돌려주는 관측기를 흉내 냈다. 두 오판이 그대로 재현됐다. 요청값은 이전 응답의 단순 재사용을 가려낸다. 관측기가 새로 읽었는지, 복제본이 최신인지, 기록이 빠짐없는지는 독립적으로 입증하지 못한다. 기존 시각 검사를 유지했다.
- **조회 중 재전송**을 명시적 시도 목록에 추가하면 `attempts-changed`로 보류했다. 새 시도의 중복 건너뜀 보고까지 받은 뒤 다시 조회하면 1건으로 통과했다. 실험 초기에 도착 영수증만 와도 목록이 바뀐 것으로 표시해 원인 확인 검사가 실패했다. 시도 ID와 수신자를 먼저 대조하도록 고친 뒤 전체 실험을 두 번 완료했다.
- **수신 노드의 시각 함수만 90초 빠르게** 설정했다. 한 건은 `clocks-disagree`로 보류됐다. 두 번째 커밋 뒤 작업자가 보고 전에 종료돼도 2건으로 중복을 판정했다. 실제 기기 시계의 장기적인 오차는 검증하지 않았다.

### 판정 재현

송신 측에서는 `crowstamp result seoul#1 seoul#2 --operation invoice-42 --source orders-db --observed - --json`과 같은 형식으로 전달 기록과 관측을 대조했다. [판정 입력 19개](evidence/result-20261229.jsonl)에 송신 노드가 `attempts`로 돌려준 사실, SQLite 관측, CLI의 판정과 종료 코드를 남겼다. 자동 실행 11개, 실제 인계 전후 2개, 시각 실험 6개다. 시각 실험에는 관측 종료 시각을 편집하기 전의 파일과 다시 읽은 파일을 담았다. 원본 메시지, 연결 코드, 모델 대화는 싣지 않았다.

```sh
node --test test/unit/after-reports.test.js
```

이 명령은 기록된 입력으로 판정을 재현하고, 별도의 합성 입력으로 응답 재사용과 관측 도중의 상태 변화를 시험한다. 네트워크 연결이나 모델 호출을 반복하지 않는다.

Windows의 Node 24.22.2에서 `npm test`는 144개 통과, 유닉스 소켓 전용 1개 제외였다. `npm run test:e2e`는 39개 모두 통과했다. `node .github/scripts/package-smoke.mjs`는 임시 폴더에 패키지를 설치하고 데모, 재시작 예제 7개, 라이브러리 가져오기, 시작·상태·진단·정지를 확인했다. 실험 스크립트와 판정 입력은 npm 패키지에 넣지 않았다.

## 0.3.0 개발판 (2026-12-29, 배포 전)

같은 PC의 Windows와 WSL2 Ubuntu 24.04에서 합성 데이터로 실행했다. 모두 자동 테스트이고 모델 호출은 없었다. 아래 검사에서는 npm을 오프라인으로 두고 로컬 캐시를 썼다. 표는 시계와 동기화 관련 수정을 마치고 제품 코드를 고정한 뒤 05:48부터 05:59까지 실행한 결과다.

| 실행 | Windows, Node 24.22.2 | Windows, Node 22.18.0 | WSL2 Ubuntu, Node 22.20.0 |
| --- | --- | --- | --- |
| `npm test` | 137개 통과, 유닉스 소켓 경로 검사 1개 건너뜀 | 137개 통과, 1개 건너뜀 | 138개 통과 |
| `npm run test:e2e` | 39개 통과 | 39개 통과 | 39개 통과 |
| `node .github/scripts/package-smoke.mjs` | 임시 폴더에 설치한 0.3.0의 데모, 재시작 예제, 라이브러리, 노드 시작, 상태, 진단, 정지 통과 | 같은 검사 통과 | 같은 검사 통과 |

표에는 각 환경에서 `npm run test:e2e`로 12개 파일을 순차 실행한 결과를 적었다. 앞서 04:22부터 04:27까지는 당시 개발판을 네 파일씩 세 묶음으로 나눠 실행했고 세 환경에서 각각 39개가 통과했다.

Windows Node 22에서 단위 테스트를 돌리는 중 기존 릴레이 검사에 간헐적인 `fetch failed`가 있었다. 한 번은 용량 검사 한 건, 다른 한 번은 같은 로컬 릴레이를 쓰는 네 건이 실패했다. 만료와 용량 검사만 다섯 차례 반복했을 때와 파일 전체를 따로 실행했을 때는 통과했다. 릴레이 코드를 변경하지 않고 04:49에 당시의 `npm test`를 두 번 연이어 실행했을 때도 실패가 없었다.

05:45에는 WSL2의 연속 전송 단위 테스트에서 WebRTC 연결 설정이 한 차례 실패했다. 원격 응답을 처리할 때 `Got a remote candidate without ICE transport`가 나왔다. 같은 테스트를 따로 여덟 번 실행하고 단위 테스트 전체를 다시 실행했을 때 모두 통과했다. 이후 동일한 코드로 세 환경에서 전체 검사를 다시 실행한 결과가 위 표다. 앞선 릴레이와 WebRTC 실패의 원인은 확인하지 못했다.

추가한 회귀 테스트는 양쪽 시계가 함께 뒤로 가서 요청 전에 끝난 관측이 잘못 인정되는 경우, 동기화로 영수증 순서가 바뀐 경우, 범위가 맞지 않을 때 오류가 입력값을 되풀이하는 경우를 다룬다. 연결 교체 중 이전 연결의 프레임 확인 응답이 실패하는 조건도 넣었다. 이때 `order-write`로 이전 연결이 닫혀도 두 변경은 새 연결이 열린 뒤 수신함에 각각 한 번씩 나타났다. 전송 계층의 동작은 변경하지 않았다.

`node --test test/unit/result.test.js`의 33개 검사에는 두 시도 사이에 시계가 뒤로 간 경우, 다른 기록만이 시계 변경을 보여 주는 경우, 한쪽의 빠른 시계를 바로잡은 경우, 동기화에 뒤의 읽기만 남은 경우가 포함된다. 시계가 어긋났어도 저장소에 같은 작업과 리비전에 속한 별개의 커밋 두 건이 명시된 경우를 확인했다. 시각은 테스트 안에서만 바꿨다. 두 로그에 시계 변경을 알아낼 단서가 없다면 이전에 만든 관측 파일이 여전히 잘못 인정될 수 있다. 마지막 보고가 온 뒤 새로 관측해야 한다.

### 완료 보고와 실제 커밋

`node examples/result-restart.js`는 실제 노드 두 개와 SQLite를 쓴다. 작업자 프로세스를 커밋한 직후, 보고하기 전에 강제로 종료한다. 세 환경에서 결과가 같았다.

| 상황 | 전달 판정 | 커밋 | `crowstamp result` |
| --- | --- | --- | --- |
| 트랜잭션이 롤백됨 | applied | 0 | not-committed |
| 커밋하고 보고함 | applied | 1 | committed-once |
| 보고 전에 종료된 뒤 재시도 | applied | 2 | committed-more-than-once |
| 같은 상황, 트랜잭션 안에서 중복 방지 | applied | 1 | committed-once |
| 같은 요청을 새 변경으로 다시 보냄 | applied, applied | 2 | committed-more-than-once |
| 같은 상황, 트랜잭션 안에서 중복 방지 | applied, skipped | 1 | committed-once |
| 보고 전에 종료되고 아직 재시도하지 않음 | arrived-awaiting-read | 1 | not-established |

원장과 별개로 계좌 잔액을 확인했다. 줄어든 금액 80이 10씩 원장 8건과 맞았다.

**Linux에서 찾은 문제.** 예제의 첫 판은 WSL2에서 네 번 중 세 번 실패했다. 노드가 빨리 떠서 원장을 만든 지 2초가 되기 전에 첫 변경을 보냈고, 명령은 관측 시작이 늦다며(`window-starts-late`) 판정을 미뤘다. 예제가 2초를 기다리게 고친 뒤 네 개씩 동시에 두 차례, 여덟 번 모두 통과했다. 위 표는 고친 뒤의 결과다.

### 추가 확인

아래는 Windows, Node 24에서 저장소에 넣지 않은 일회성 스크립트로 확인했다.

1. **0.2.0과 섞어 쓰기.** 0.2.0 배포 커밋(`17f88e8`)의 소스로 노드를 띄워 0.3.0과 짝지었다. 0.3.0이 보내고 0.2.0이 받은 변경의 결과를 확인할 수 있었다. 0.2.0 노드에 새 명령을 쓰자 노드를 다시 시작하라고 안내하고 종료 코드 3을 냈다. 같은 노드에 대한 `delivery`, `why`, `peers`, `status` 출력은 두 버전이 같았다. 0.2.0이 쓰던 폴더를 0.3.0으로 시작해 이전 기록으로 결과를 확인했고, 다시 0.2.0으로 시작할 수 있었다.
2. **반례.** 실제 노드에 CLI로 48가지를 시도했다. 손상됐거나 범위가 다른 관측 파일 22가지, 짧은 창, 빠뜨린 재전송, 섞인 리비전, 끝없는 입력, Windows PowerShell 5.1의 리디렉션과 파이프, 조회 전후의 노드 폴더 비교가 들어 있다. 모두 문서에 적은 대로 동작했다. 관측할 때 열려 있던 트랜잭션이 보이지 않는 한계도 재현했다.
3. **테스트의 빈틈.** `src/result.js`의 규칙을 하나씩 바꾼 67가지 변형에서 단위 테스트가 모두 실패했다.

이번 개발판으로 물리 기기 두 대, 시계가 실제로 어긋난 두 기계, SQLite가 아닌 저장소, LLM 클라이언트, macOS는 검증하지 않았다. 어긋난 시계는 단위 테스트에서 시각을 바꿔 확인했을 뿐이다.

## 0.2.0 개발판 (2026-12-28, 배포 전)

Windows와 같은 PC의 WSL2 Ubuntu 24.04에서 합성 메시지로 실행했다. 자동 테스트와 아래 추가 실험 모두 모델 호출 없이 진행했다.

| 명령 | Windows, Node 24.22.2 | WSL2 Ubuntu, Node 22.20.0 |
| --- | --- | --- |
| `npm test` | 103개 통과, 유닉스 소켓 경로 검사 1개 건너뜀 | 104개 통과 |
| `npm run test:e2e` | 34개 통과 | 34개 통과 |
| `node .github/scripts/package-smoke.mjs` | 임시 폴더에 설치한 0.2.0의 데모, 라이브러리, 노드 시작, 상태, 진단, 정지 통과 | 같은 검사 통과 |

### 연결 장애와 복구

- `node --test test/e2e/doctor.test.js`는 실제 WebRTC 연결과 루프백 릴레이를 쓴다. 릴레이만 끄자 `doctor`가 릴레이를 `unreachable`, 상대를 `open`으로 표시했다. 그 상태에서 보낸 첫 변경은 읽음과 반영 보고까지 진행됐다.
- 이어서 수신 노드를 중단하고 두 번째 변경을 보냈다. 송신 노드가 1초, 2초, 4초, 8초로 대기를 늘려 예약했다. 5초 주기 점검이 대기를 앞당기지 않았다. `doctor`는 `backoff`, 마지막 실패 사유 `relay-unreachable`, 다음 시각을 표시했다. 릴레이와 수신 노드를 다시 시작하자 코드 교환 없이 연결됐고 다음 두 번의 받은편지함 조회에서 차례로 한 건과 0건이 나왔다. 반영 보고도 돌아왔다.
- `test/unit/doctor.test.js`는 모의 시계로 60초 상한과 타이머 취소를 확인했다. 실제 시간으로 60초씩 기다린 실험은 아니다. 진단에 응답하지 않는 제어 연결, 구버전 응답, 릴레이의 리디렉션, 큰 응답, 잘못된 JSON과 시간 초과도 시험했다.
- `test/unit/hello.test.js`에서 상대의 준비 신호를 지연시키자 진단이 `waiting-for-hello`에서 `down`으로 바뀌고 `hello-timeout`을 기록했다. `test/unit/recovery.test.js`에서는 릴레이가 제안과 응답을 전달한 뒤 HTTP 응답만 유실된 상황을 모의했다. 이미 열린 링크로 다음 변경이 도착했다. 프레임 순서 오류 뒤에는 자동 시도가 세 번으로 제한됐고 수동 연결로 재개했다.

### 버전과 운영체제를 섞은 추가 확인

두 실험 모두 `node --input-type=module -`에서 `src/cluster.js`로 별도 노드 프로세스를 시작했다. 새 임시 노드에는 `--no-stun`을 주고 TURN을 끈 채로 두었다.

1. **0.1.5와 0.2.0**. Windows에서 아래 공개 패키지와 SHA-256이 일치하는 0.1.5 묶음을 풀어 0.2.0과 짝지었다. 안전 번호가 같았고 프레임 순서 검사가 켜졌다. 0.2.0 CLI로 구버전 노드를 진단하자 제어 연결은 정상이고 버전은 알 수 없어 `pending`을 반환했다. 수신 노드를 한 차례 재시작해 자동 재연결을 확인한 뒤, 같은 폴더에서 0.2.0으로 교체했다. 안전 번호와 읽지 않은 한 건이 유지됐고 한 번 읽은 뒤 반영 보고가 돌아왔다.
2. **Windows와 WSL2 사이**. Windows에서 제안하고 WSL2에서 수락했다. 양쪽 `doctor`가 통과했다. WSL2 노드를 끄자 Windows에서 `down`과 `channel-closed`를 확인했다. 변경 한 건을 대기시킨 뒤 WSL2 노드를 시작하고 `connect`와 `accept`로 다시 연결했다. 한 번 읽고 반영을 보고했으며 양쪽 진단이 다시 통과했다.

이번 개발판으로 물리 기기 두 대, 대칭형 NAT, 외부망 전환, 실제 패킷 손실, 외부 TLS 릴레이, 실제 TURN 경유, macOS와 LLM 클라이언트는 검증하지 않았다.

## 0.1.5 (2026-12-28 배포)

### 공개 npm 패키지 설치 확인

12월 28일 15시 38분에 [`@sinsickworks/crowstamp@0.1.5`](https://www.npmjs.com/package/@sinsickworks/crowstamp/v/0.1.5)가 공개됐다. 배포 직후 npm의 `latest`가 0.1.5를 가리켰다. [`v0.1.5` 태그의 커밋](https://github.com/sinsickworks/crowstamp/commit/69c12a08c2065daa988d63c16d6833be37204725)을 새로 복제해 만든 파일과 레지스트리에서 다시 받은 파일은 모두 95,774바이트, 파일 31개였다. 두 묶음의 SHA-256이 일치했다.

```text
e834628bf0a03eddef2e8bca0823b5a8d2d758c3c211ffb8af290f24957ec005
```

두 환경 모두 빈 npm 캐시로 시작했고 계정 인증 정보 없이 공개 레지스트리를 사용했다.

| 환경 | 실행 방법 | 결과 |
| --- | --- | --- |
| Windows, Node 24.22.2 | 버전을 지정하지 않고 `npx --yes @sinsickworks/crowstamp demo --json` 실행 | CLI 0.1.5, 세 건 모두 통과 |
| WSL2 Ubuntu, Node 22.20.0 | 임시 경로에 `@sinsickworks/crowstamp@0.1.5`를 전역 설치한 뒤 `crowstamp demo --json` 실행 | CLI 0.1.5, 세 건 모두 통과 |

두 환경에서 안전 번호가 일치했고 프레임 순서 검사가 켜졌다(`safetyMatch`와 `frameOrder`가 모두 `true`). 각 환경 안에서 두 노드와 스크립트로 동작하는 MCP 클라이언트를 실행했다. 언어 모델은 호출하지 않았다.

| 메시지 | 확인한 동작 |
| --- | --- |
| `seoul#1` | 첫 세션이 한 번 읽고 한 번 반영을 보고했다. |
| `seoul#2` | 세션 2가 받은편지함을 건너뛰자 `unread-at-checkpoint`가 나왔다. 세션 3이 재전송 없이 같은 요청을 읽고 반영을 보고했다. |
| `seoul#3` | 도착 영수증을 일부러 누락시켰다. 재연결 후 같은 ID를 다시 보내자 수신 노드가 중복 한 건을 걸렀다. 에이전트에게는 한 건만 전달됐다. |

첫 실패는 의도한 동작이다. 최종 결과는 `PASS · 0 fail · 3 pass · 0 pending`이다. `applied`는 에이전트의 반영 보고이며 실제 코드 변경 여부는 검사하지 않는다.

같은 버전을 직접 실행하려면 Node.js 22 이상에서 다음 명령을 사용한다.

```sh
npx @sinsickworks/crowstamp@0.1.5 demo
```

### 배포 커밋의 자동 테스트

[`69c12a0`의 GitHub Actions 실행](https://github.com/sinsickworks/crowstamp/actions/runs/52239375138)에서 Windows와 Ubuntu의 Node 22·24 조합 네 개가 단위 테스트, 종단 간 테스트, 패키지 설치 검사를 모두 통과했다. macOS 네 작업은 실행기를 배정받지 못한 채 첫 단계 전에 취소됐다. 전체 실행은 실패로 표시되며 이 버전의 macOS 결과는 없다.

### 배포 전 로컬 검증

한 PC에서 Windows와 WSL2 Ubuntu를 사용했다. 테스트에는 합성 메시지를 썼다.

| 명령 | Windows, Node 24.22.2 | WSL Ubuntu, Node 22.20.0 |
| --- | --- | --- |
| `npm test` | 97개 통과, 유닉스 전용 1개 건너뜀 | 98개 통과 |
| `npm run test:e2e` | 33개 통과 | 33개 통과 |
| `node .github/scripts/package-smoke.mjs` | 설치본 데모, 라이브러리, 노드 시작과 정지 통과 | 같은 검사 통과 |

- **순서 검사** — `test/unit/order.test.js`는 모의 시계로 역순 수신, 중복, 개수와 바이트 한도, 빈자리 시간 초과, 마지막 프레임 확인 지연과 타이머 해제를 시험한다.
- **복구** — `test/unit/recovery.test.js`는 실제 WebRTC와 로컬 릴레이를 쓴다. 송신 직전에 한 프레임을 붙잡아 다음 프레임을 앞서 보내고, 붙잡은 프레임을 두 번 보냈다. 수신 순서는 원래 순서였고 중복 도착은 없었다. 다음에는 한 프레임을 보내지 않아 재연결과 재전송을 유도했다. 이때만 수신 대기 시간을 150ms로 줄였다. 이후 한도를 넘는 순번을 반복해서 보내 복구 시도가 세 번으로 제한되고, 수동 연결로 재개할 수 있는지 확인했다.
- **구버전** — Windows에서 `npm pack @sinsickworks/crowstamp@0.1.4`로 받은 기존 패키지와 개발본의 노드를 한 프로세스에서 실행했다. 0.1.5 쪽이 초대했고, 0.1.4 쪽이 재연결을 시작했다. 두 연결 모두 `frameOrder`가 false였고 양방향 네 건이 각각 도착, 읽음, 반영 보고까지 진행됐다.
- **Windows와 Ubuntu 사이** — [기존 재현 스크립트](https://sinsickworks.github.io/crowstamp/cross-demo.mjs)에 순서 검사 활성화 확인을 추가했다. 한 번 보낸 같은 ID를 두 세션이 차례로 읽었고, 두 번째 세션이 반영을 보고했다. Windows에서 응답의 합을 따로 확인했다. 모델 호출은 없었다.
- **범위** — 이 버전으로 서로 다른 두 물리 기기 사이의 통신은 시험하지 않았다.

## 두 컴퓨터 사이 실행 (0.1.3, 2026-12-24)

서로 다른 두 컴퓨터에서 실제 에이전트 클라이언트로 두 번 실행했다. 조건마다 한 번씩이고, 되풀이하지 않았다.

**환경**
- **seoul:** Windows 11, Node.js 24. **busan:** Linux, Node.js 22.
- **패키지:** 양쪽 모두 npm의 `@sinsickworks/crowstamp@0.1.3`. 릴레이는 쓰지 않았다.
- **에이전트:** 양쪽 모두 Claude Code 2.1.358(claude-opus-5-6). 화면 없이 `claude -p`로 실행했다.

| | 1차: 같은 집 네트워크 | 2차: 휴대폰 핫스팟과 집 인터넷 |
| --- | --- | --- |
| STUN | 끔 | 켬(공개 서버 하나) |
| 연결 경로 | 기록하지 않음. 두 컴퓨터를 잇는 VPN을 탔을 수 있음 | 양쪽 모두 공인 주소(`srflx`)끼리 UDP로 직접 연결 |
| 안전 번호 | 양쪽이 같음 | 비교하지 않음 |
| `seoul#1`(필드 이름 변경) | busan 세션 1이 읽고 코드를 고친 뒤 반영 보고 | 같음 |
| `seoul#2`(헤더 추가), busan 세션 2 뒤 | 도착 1, 읽음 0, 판정 `fail` | 같음 |
| `seoul#2`, busan 세션 3 뒤 | 재전송 없이 읽음 1, 반영 보고 1, 판정 `pass` | 같음 |

- **일부러 만든 조건:** busan 세션 2에는 수신함을 읽지 말라고 지시했다. 에이전트가 저절로 빠뜨린 것이 아니다.
- **코드 확인:** 반영 보고와 별도로, 고친 파일을 실행마다 가짜 서버에 한 번 돌렸다. 새 필드에서 이름을 읽었고 서버가 `X-Api-Version: 2`를 받았다.
- **2차의 측정 방법:** 패키지는 고치지 않았다. 시험용 로더로 seoul의 WebRTC를 Wi-Fi 어댑터에 묶어 VPN을 타지 못하게 했고, 양쪽에서 선택된 후보의 종류만 기록했다. 양쪽 모두 NAT 뒤에 있었고, 목적지가 달라도 같은 외부 주소와 포트를 쓰는 NAT였다. 직접 연결이 쉬운 조건이다.
- **짝짓기 코드:** 사람이 옮기지 않았다. 스크립트가 별도의 비공개 연결로 옮겼다.
- **하지 않은 것:** 대칭형 NAT, 느리거나 끊기는 네트워크, 공개 릴레이, Codex, 오래 켜 둔 노드.
- **원자료:** 이 저장소에 넣지 않았다. 그래서 이 요약은 저장소만으로는 대조할 수 없다.

## 0.1.4 (2026-12-25 배포)

STUN 기본값, `--turn bu-ble`, 늦게 붙여 넣은 응답 코드의 기록이다. 두 컴퓨터 실행은 버전 번호를 0.1.4로 올리기 전의 같은 소스로 했다.

### 늦게 붙여 넣은 응답 코드

배포된 0.1.3에서 먼저 결함을 확인하고, 고친 코드로 같은 조건을 다시 돌렸다. 조건마다 한 번씩이다.

| 조건 | 0.1.3 | 고친 코드 |
| --- | --- | --- |
| 한 PC, 10·20·28초 뒤 | 붙음 | 1·35·75초 뒤 모두 붙음 |
| 한 PC, 35·60초 뒤 | **붙지 않음** | 위와 같음 |
| 한 PC, 응답 쪽에서 상대로 가는 길을 막음(NAT 흉내) | 재지 않음 | 1·38·75초 뒤 모두 붙음 |
| 한 PC, 초대하는 쪽은 0.1.3이고 응답하는 쪽만 고친 코드 | - | 45초 뒤 붙음 |
| 두 컴퓨터, 같은 집 네트워크 | 50초 뒤 **붙지 않음** | 75초 뒤 붙음 |
| 두 컴퓨터, 양쪽 TURN, 직접 주소를 가림 | - | 50초 뒤 붙음(중계 주소와 공인 주소 사이) |

### TURN

실제 bu-ble 접속 정보와 Cloudflare TURN 서버를 썼다. 주소를 가리는 것은 시험용 로더가 했고 Crowstamp 코드는 고치지 않았다.

- **양쪽 TURN, 중계 주소만 알려 줌:** 0.5초 만에 붙음.
- **한쪽만 TURN:** 0.8초 만에 붙음.
- **대조군, TURN 없이 중계 주소만 알려 줌:** 예상대로 붙지 않음.
- **45초 뒤 붙여 넣음:** 초대하는 쪽에 TURN이 있으면 붙었다. 응답하는 쪽에만 있거나, 양쪽이 서로의 중계 주소만 쓸 수 있으면 붙지 않았다.
- **TCP와 TLS:** 라이브러리가 지원하지 않는다고 경고했고, 붙지 않았다.

### 자동 테스트

- **Windows, Node.js 24:** 단위 89개 중 88개 통과, 1개 건너뜀(유닉스 전용). 종단 간 33개 모두 통과. 데모와 패키지 설치 확인도 통과.
- **Linux(WSL), Node.js 22:** 단위 89개, 종단 간 33개 모두 통과.
- **개발 중에 잡은 결함:** 다시 시작하는 코드가, 이미 한 번 붙었던 연결이 끊겼을 때도 다시 시작했다. 기존 `hello` 테스트가 잡았고, 이 경우를 막는 테스트를 더했다.

### npm 배포와 설치 확인

- **배포:** 2026-12-25 00:00에 [`@sinsickworks/crowstamp@0.1.4`](https://www.npmjs.com/package/@sinsickworks/crowstamp)로 배포했고 `latest`가 0.1.4다. 태그 `v0.1.4`의 커밋(`51e7f01`)을 새 클론에서 묶은 파일이다.
- **내용 대조:** 레지스트리에서 받은 묶음(86,649바이트, 파일 28개)이 올린 파일과 바이트 단위로 같았다.
- **레지스트리에서 설치:** Windows(Node.js 24.22.2)와 Linux(WSL2 Ubuntu, Node.js 22.20.0)에서 빈 캐시로 설치했다. 한 기계에서 노드 두 개를 띄워 짝지었고, 40초 뒤에 붙여 넣은 응답 코드로도 붙었다.
- **CI:** [실행 51606956377](https://github.com/sinsickworks/crowstamp/actions/runs/51606956377)에서 Ubuntu와 Windows 작업 네 개가 통과했다. macOS 작업 네 개는 두 번 시도했지만 두 번 모두 실행기를 받지 못해 한 단계도 돌지 않고 취소됐다. macOS 결과 없이 배포했다.

### 검증하지 않은 범위

- 실제 대칭형 NAT와 회사망. 주소를 가려 흉내 낸 것뿐이다.
- 서로 다른 네트워크 사이에서 늦게 붙여 넣은 코드.
- 접속 정보가 만료될 만큼(24시간) 오래 켜 둔 TURN 연결.

## Crowstamp로 이름 변경 (0.1.3, 2026-12-21)

Windows 11 x64, Node.js 24.22.2에서 확인했다. 모든 실행은 한 PC에서 자동화한 테스트다.

| 명령 | 결과 |
| --- | --- |
| `npm test` | 79개 중 78개 통과, 유닉스 전용 1개 건너뜀 |
| `npm run test:e2e` | 30개 통과. 두 MCP 버전 협상에서 서버 이름 `crowstamp`와 기존 도구 9개 확인 |
| `npm run demo` | 3개 통과 |
| `node .github/scripts/package-smoke.mjs` | `@sinsickworks/crowstamp@0.1.3` 26개 파일. 빈 프로젝트에 설치한 뒤 명령, 공개 심볼 11개, 노드 시작·조회·중지 확인 |

[커밋 `4a076f2`의 CI](https://github.com/sinsickworks/crowstamp/actions/runs/50641589291)에서 Ubuntu·Windows·macOS Intel·macOS arm64 각각 Node 22와 24의 8개 작업이 모두 성공했다. 이전 커밋에서 취소됐던 arm64 작업도 이번에는 실제로 실행됐다. 작업마다 `npm ci`, 단위 테스트, 종단 간 테스트와 패키지 설치를 확인했다.

별도의 일회성 전환 시험에서 npm의 `@sinsickworks/raven@0.1.2`로 노드 두 개를 만들고 짝을 맺었다. 하나의 수신함에 읽지 않은 메시지를 남기고 그 노드를 멈췄다. 같은 폴더로 Crowstamp를 실행하자 신원·짝·제어 토큰·변경 본문 파일이 전과 같았고 안전 번호와 미열람 건수도 유지됐다. 기존 상대와 코드로 재연결하고 두 방향 모두 MCP로 읽고 처리 보고를 보냈다. 양쪽 판정이 모두 `applied`, `pass`였다. 공개 릴레이나 서로 다른 기기에서는 시험하지 않았다.

## 0.1.3 (배포 전, 2026-12-19)

아래 결과는 `c2747d2` 위에 0.1.3 변경을 적용한 작업 폴더에서 커밋 전에 확인했다. 푸시 이후의 CI 결과는 [GitHub Actions](https://github.com/sinsickworks/crowstamp/actions/workflows/ci.yml)에서 확인할 수 있다.

**바꾼 것:** 새 링크에서 양쪽이 채널이 열리고 처리기가 붙은 뒤 `hello`를 한 번 보내고, 상대 `hello`가 그 연결로 오기 전에는 다른 것을 보내지 않는다. 동작은 [TECHNICAL.ko.md](TECHNICAL.ko.md)의 "링크 준비", 바뀐 점은 [CHANGELOG.md](CHANGELOG.md)에 있다.

**검토 뒤 더한 것(같은 날):** 채널이 열려 상대 `hello`를 기다리는 동안, 그 상대와 열린 링크가 따로 없으면 CLI와 MCP에 `link down` 대신 `link opening`으로 보이게 했다. JSON과 MCP 구조화 결과는 `state: "down"`을 그대로 두고 `waiting: "peer-hello"`만 더한다. 아래 결과는 이것까지 넣은 최종 코드로 다시 돌린 것이다. 그 전 코드로 돌린 것은 따로 적었다.

### 자동 테스트

**환경**
- **기계:** 한 대다. Windows 11 Pro(10.0.26300, x64)와, 같은 기계의 WSL2 Ubuntu 24.04.3(커널 5.15.167.4).
- **Windows:** Node.js 24.22.2, 작업 폴더에서 돌렸다.
- **Linux:** Node.js 22.21.1(npm 10.9.4). 작업 폴더를 `.git`, `node_modules`, `test-results` 없이 묶어 WSL 홈 아래 새 폴더에 풀고 `npm ci`로 설치했다. 줄바꿈은 LF였다.
- **방식:** 0.1.2와 같다. 실제 WebRTC를 호스트 후보만으로 맺었고, 본문은 모두 합성 데이터다.

**결과**

| 환경 | 단위 `npm test` | 종단 간 `npm run test:e2e` | 데모 `npm run demo` | 패키지 확인 |
| --- | --- | --- | --- | --- |
| Windows · Node 24.22.2 · 작업 폴더 | 76개 중 75 통과, 1 건너뜀(유닉스 전용) · 8.5초 | 30/30 · 83초 | PASS · 6.9초 | 통과 |
| Linux · Node 22.21.1 · 새 폴더에 `npm ci` | 76/76 · 7.8초 | 30/30 · 42초 | PASS · 3.8초 | 통과 |

- **패키지 확인:** `node .github/scripts/package-smoke.mjs`. 묶음은 `@sinsickworks/raven@0.1.3`, 파일 25개였고, 설치한 `raven --version`이 0.1.3이었다. 배포하지 않았다.
- **데모:** 두 환경 모두 `PASS · 0 fail · 3 pass · 0 pending`이었다.

**새 테스트**

테스트 이름은 저장소의 것 그대로다.

- `test/unit/link.test.js`: `Link` 둘을 이 프로세스 안에서 직접 잇는다. 받는 쪽 처리기를 늦게 붙일 때는 테스트 안에서 그 연결의 `onDataChannel`만 덮어 콜백을 늦춘다. 제품 코드에 테스트용 경로를 넣지 않았다.
  1. "a message the data channel queues counts as sent, and every one arrives in order": 0.1.2의 테스트 그대로다. 60 × 약 60KB 묶음의 순서를 확인한다. 바뀐 것은 `open`이 상대 `hello` 뒤에 온다는 점이다.
  2. "with a receiver that sets up late, only the hello goes out before its hello comes back, and a burst then arrives in order": 받는 쪽이 250ms 늦다. 그 사이 보내는 쪽의 `send`가 거부되는지, 보내는 쪽이 받는 쪽이 처리기를 붙인 뒤에야 열리는지 본다.
  3. "a burst sent as soon as the link opens arrives in order, however late within 50 ms the receiver sets up": 받는 쪽이 0, 2, 5, 10, 20, 50ms 늦을 때마다 60 × 약 60KB 묶음을 보낸다. 0.1.2 코드에서 실패하는지는 아래에서 확인했다.
  4. "a peer that does not say hello in time: the link closes without opening, and the late handler on the other side does no harm"
  5. "frames a 0.1.2 peer sends before or right after its hello are handed over after the hello, in the order they came": 0.1.2처럼 보내는 상대를 채널에 직접 써서 흉내 낸다.
  6. "too many frames before the hello, or a malformed hello, close the link; a second hello is refused and the link stays open"
  7. "a hello is what 0.1.2 and later send; anything else is not one"
- `test/unit/hello.test.js`: 노드 둘을 이 프로세스 안에서 각자 폴더로 띄우고 실제 WebRTC로 잇는다. 응답하는 쪽 처리기를 위와 같은 방법으로 늦춘다. `hello` 시간 제한은 `RavenNode`의 `helloTimeoutMs` 옵션(이번에 더함)으로 3초로 줄인다.
  1. "changes sent while a new link waits for the peer's hello are kept, then go out by themselves, in order": 약 7.9KB 변경 30개. 10개는 연결 중에, 20개는 채널이 열려 상대 `hello`를 기다리는 동안 보낸다. 모두 `queued`이고, 본문이 먼저 디스크에 있고, `sent`는 모두 `link-open` 뒤에 있고, 받는 쪽 도착 순서가 보낸 순서와 같은지 본다. 기다리는 동안 `peers`와 제어 연결의 `status`가 링크를 `{ gen: null, state: "down", waiting: "peer-hello" }`로 보이는지, 그때 보낸 20개의 답에 `waiting: "peer-hello"`가 붙는지, 열린 뒤에는 `{ gen: 1, state: "open" }`만 남는지 본다.
  2. "a peer that does not say hello in time: the link shows as opening, then down; what was queued stays queued, and the next reconnect delivers it": 먼저 링크가 없을 때 `send`가 전처럼 `busan is not connected now`로 답하는지 본다. 그 뒤 받는 쪽이 6초 늦는다. 3초짜리 기다림 동안 CLI `raven peers`, `raven status`, `raven delivery`를 별도 프로세스로, MCP `status`와 `send`를 `raven mcp`에 붙은 MCP SDK 클라이언트로 동시에 부르고, 모두 `link opening`과 기다린다는 설명을 내는지, 그 답이 다 올 때까지 링크가 아직 기다리고 있었는지 본다. `hello-timeout`으로 닫힌 뒤에는 `peers`가 `{ gen: null, state: "down" }`, CLI와 MCP가 `link down`, MCP `send`가 `is not connected now`로 돌아가는지 본다. 그동안 쌓인 변경은 `pending / queued`로 남고, 다음 수동 재연결에서 셋 다 도착한다.
  3. "a reconnect while a link is open: sends use the open link until the new one is open, then the new one": 새 링크가 기다리는 동안에도 `peers`는 열린 이전 링크만 보이는지 본다.
  4. "each side said hello once per link and refused nothing"

**반복 실행**(매번 프로세스를 새로 띄움)
- **최종 코드:**
  - Linux · Node 22.21.1: `node --test test/unit/hello.test.js` 20번, `node --test test/unit/link.test.js` 20번 모두 통과.
  - Windows · Node 24.22.2: `hello.test.js` 15번, `link.test.js` 10번 모두 통과.
- **검토 전 코드:** Linux에서 `link.test.js` 50번, `hello.test.js` 20번, Windows에서 `link.test.js` 30번, `hello.test.js` 15번 모두 통과했다. 그 뒤 `src/link.js`는 주석만 바뀌었고 `link.test.js`는 그대로다.
- **기다리는 동안 부르는 데 걸린 시간:** `hello.test.js` 2번의 CLI 세 번과 MCP 두 번은 3초 기다림 안에 끝나야 한다. Windows에서 저장소 밖 사본으로 5번 재어 보니 345–372ms였다.

**0.1.2 코드가 같은 조건에서 실패하는지**
- **시험 스크립트:** 저장소 밖의 스크립트로 위 3번과 같은 일을 한다. 받는 쪽 처리기를 N ms 늦게 붙이고, 보내는 쪽이 `open`을 알리자마자 60 × 약 60KB를 보낸다. `src/link.js`만 0.1.2 것(`c2747d2`, 아래 "버전 혼합"과 같은 사본)과 0.1.3 것으로 바꿔 Linux · Node 22.21.1에서 돌렸다. 숫자는 순서가 바뀐 실행 수다. 순서가 바뀐 실행에서도 60개가 모두 한 번씩 왔다.

| 받는 쪽 지연 | 0.1.2 `link.js` | 0.1.3 `link.js` |
| --- | --- | --- |
| 0ms | 30번 중 7 | 30번 중 0 |
| 2ms | 30번 중 7 | 30번 중 0 |
| 5ms | 30번 중 13 | 30번 중 0 |
| 10ms | 30번 중 14 | 30번 중 0 |
| 20ms | 30번 중 11 | 30번 중 0 |
| 50ms | 30번 중 8 | 30번 중 0 |
| 250ms | 50번 중 0 | 50번 중 0 |

- **250ms에서 0인 까닭:** 그때쯤이면 묶음 전체가 처리기가 붙기 전에 받는 쪽 큐에 들어와 있다. 큐를 비우는 동안 새로 오는 메시지가 없어서 바뀌지 않는다. 그래서 2번 테스트는 기다림의 규칙을 보고, 순서는 짧은 지연을 쓰는 3번 테스트가 본다.
- **3번 테스트 자체:** 테스트 파일을 저장소 밖으로 복사해 import만 0.1.2 `src/link.js`로 바꿔 20번 돌렸다. 20번 모두 순서가 바뀌어 실패했다(예: 받는 쪽 0ms에서 6이 5보다 먼저).
- **작업 전의 별도 실험:** 같은 환경에서 받는 쪽을 5ms 늦췄을 때, 열리자마자 보내면 50번 중 14번, 상대 `hello`를 기다린 뒤 보내면 50번 중 0번 순서가 바뀌었다. 이번 변경의 출발점이었다.
- **원인:** 확인하지 않았다. node-datachannel과 libdatachannel 소스에서 읽은 가능성은 TECHNICAL.ko.md의 "링크 준비"에 적었다. 위 결과와 맞지만 네이티브 쪽을 계측하거나 디버거로 본 것은 아니다.

### 개발 중에 잡은 결함

1. **Windows에서 프로세스가 죽음(0xC0000005)**
   - 첫 구현은 링크가 닫힌 뒤에 넘어온 채널을 처리기 없이 닫기만 했다. node-datachannel은 채널 객체를 닫힘 처리기를 거쳐서만 목록에서 빼므로, 객체가 수거된 뒤에도 목록에 남았다. 그 뒤 `cleanup()`(`stopRtc()`가 부른다. 노드가 멈출 때와 테스트 정리 때)이 해제된 메모리를 건드렸다. 이 설명은 소스를 읽고 결과에 맞춘 것이고, 디버거로 확인하지는 않았다.
   - 재현: `node test/unit/link.test.js`를 20번 돌려 10번 죽었다. 모든 테스트가 통과한 뒤 끝날 때였다. 테스트 하나씩은 15번씩 돌려 한 번도 죽지 않았고, 늦게 붙는 처리기 테스트와 다른 테스트가 함께 있어야 죽었다. `c2747d2`의 원래 `link.test.js`는 30번 돌려 한 번도 죽지 않았다. 0.1.2에는 이 경로가 없다.
   - 고침: 닫힌 링크에도 처리기를 붙인 다음 닫는다. 그 뒤 같은 방법으로 30번, 최종 코드로 `node --test` 30번 돌려 한 번도 죽지 않았다.
2. **새 테스트의 경쟁 조건(테스트만 고침)**
   - `hello.test.js` 3번이 Linux에서 15번 중 7번 실패했다. 이전 링크가 이쪽에서 `superseded`로 닫히기 전에, 새 링크가 먼저 열린 상대가 닫아 `channel-closed`가 됐다. 둘 다 맞는 교체다. 검사를 둘 다 받도록 고쳤고, 그 뒤 Linux 20번, Windows 15번 모두 통과했다.

### 버전 혼합(0.1.2 노드와 0.1.3 노드)

- **대상:** 0.1.2는 `c2747d2`의 사본에 `npm ci`로 설치했다. `src/`, `bin/`, `examples/`, `package.json`, `package-lock.json`이 태그 `v0.1.2`(`3aeacd7`, 배포된 묶음과 같은 커밋)와 같다. 0.1.3은 작업 폴더다.
- **방식:** 저장소 밖의 스크립트다. 두 노드를 별도 프로세스와 별도 폴더로 띄우고, 짝짓기와 재연결은 각 버전의 CLI로, 에이전트 쪽 호출은 로컬 제어 연결로 했다. MCP SDK 클라이언트는 쓰지 않았다.
- **단계:**
  - 짝짓기: 0.1.3이 초대하고 0.1.2가 답했다. 안전 번호가 같았다.
  - 방향마다 변경 하나: 도착, 읽음, 반영 보고까지 갔다.
  - 5회 반복, 회마다 네 경우: 받는 노드를 멈추고, 보내는 노드에서 약 7.9KB 변경 20개를 `queued`로 쌓고, 받는 노드를 다시 띄워 코드로 다시 이었다. 방향 둘과, 0.1.3이 제안하는 경우와 0.1.2가 제안하는 경우를 모두 했다.
  - 릴레이: 루프백 릴레이를 켜고 두 노드를 다시 띄운 뒤, 한쪽씩 다시 시작했다. 코드 없이 다시 이어졌고, 변경 하나씩이 반영 보고까지 갔다.
- **결과:** Windows(두 노드 모두 Node.js 24.22.2)와 Linux(WSL2, 두 노드 모두 Node.js 22.21.1)에서, 검토 전 코드와 최종 코드로 한 번씩, 모두 네 번 돌렸다. 네 번 모두 같았다.
  - 매번 20개 묶음 20번이 모두 다 도착했고, 보낸 순서대로였다.
  - 각 노드의 `link-open` 24개마다 상대 `hello` 기록이 하나씩 있었다(24개). 두 번 온 `hello`는 없었다.
  - 두 노드 모두 `frame-rejected`, `internal-error`, 출력의 `Uncaught`가 없었다.
- **범위:** 묶음은 약 160KB로, 단위 테스트의 3.6MB보다 훨씬 작다. 0.1.2 노드가 제안하고 열리자마자 보내는 경우는 0.1.3이 막지 못한다. 이 실행에서 순서가 바뀌지 않았다고 해서 바뀌지 않는다는 뜻은 아니다.

### 연결 대기 안내 확인

Windows에서 수신 처리기 등록을 2.5초 늦추고 `raven accept --wait 1`을 실행했다. 명령이 끝날 때 상대가 준비 중이라는 안내가 나왔다. 이때 보낸 메시지는 `queued`와 `waiting: "peer-hello"`로 표시됐고, 링크가 열린 뒤 다시 보내지 않아도 한 번 도착했다.

### 검증하지 않은 범위(0.1.3)

- **로컬 테스트 환경**에는 macOS(Intel, arm64), Windows의 Node 22, Linux의 Node 24가 포함되지 않았다.
- **실제 네트워크:** 두 기계 사이에서 돌리지 않았다. `hello` 시간 제한 10초가 느린 네트워크에서 충분한지 모른다.
- **원인:** 위 "0.1.2 코드가 같은 조건에서 실패하는지"의 원인 항목대로 확인하지 않았다.
- **이미 열린 링크의 순서:** 프레임에 번호가 없어서 순서가 바뀌거나 빠져도 알아채지 못한다. [ROADMAP.md](ROADMAP.md)의 0.1.5 계획이다.
- **0.1.2 노드가 보내는 큰 묶음:** 0.1.3 쪽에서 막지 못한다. 먼저 온 프레임 한도(64개, JSON 텍스트 2,097,152 UTF-16 코드 단위. 바이트나 메모리 한도가 아니다)는 단위 테스트에서 흉내만 냈고, 실제 0.1.2 노드로 넘겨 보지 않았다.
- **동시에 열리는 두 연결:** 양쪽이 서로 다른 연결을 고르는 경우를 일부러 만들어 보지 않았다.
- **`link opening` 표시**는 테스트에서 수신 처리기 등록을 늦춰 확인했다. 실제로 느리거나 멈춘 노드에서는 확인하지 않았다. 채널이 열리기 전(ICE, DTLS 중)에는 여전히 `link down`이다.
- **실제 에이전트:** 언어 모델이 움직이는 클라이언트로는 돌리지 않았다. `npm run repeat`도 돌리지 않았고 `evidence/`는 그대로다.

## 0.1.2 (2026-12-18)

### 자동 테스트

**환경**
- **기계:** 한 대다. Windows 11 Pro(10.0.26300, x64)와, 같은 기계의 WSL2에 있는 Linux(Ubuntu 24.04, 커널 5.15)에서 돌렸다.
- **런타임:** Windows는 Node.js 24.22.2(npm 11.19.1), Linux는 Node.js 24.11.1(npm 11.6.2)과 Node.js 22.21.1(npm 10.9.4)
- **의존성:** 0.1.1과 같다.
- **대상:** 0.1.2의 첫 커밋 `9bb90b4`의 내용이다. 커밋하기 전의 작업 폴더로 돌렸다. 그 뒤에 고친 것은 아래 "제어 소켓 경로"에 따로 적었다.
- **방식:** 0.1.1과 같다. 기계 한 대에서 노드를 별도 프로세스와 별도 폴더로 띄웠고, 실제 WebRTC를 호스트 후보만으로 맺었다. 릴레이는 루프백에서 띄웠고, 에이전트는 스크립트로 움직이는 공식 MCP SDK 클라이언트가 대신했다. 본문은 모두 합성 데이터다. 의존성을 설치할 때만 npm 레지스트리에 접속했다.

**결과**

| 환경 | 단위 `npm test` | 종단 간 `npm run test:e2e` | 데모 `npm run demo` | 패키지 확인 |
| --- | --- | --- | --- | --- |
| Windows · Node 24.22.2 · 작업 폴더 | 64/64 · 5.9초 | 30/30 · 87초 | PASS · 7.8초 | 통과 |
| Linux · Node 24.11.1 · 새 폴더에 `npm ci` | 64/64 · 5.1초 | 30/30 · 48초 | PASS · 3.6초 | 통과 |
| Linux · Node 22.21.1 · 새 폴더에 `npm ci` | 64/64 · 5.1초 | 30/30 · 48초 | 3 pass · 4.2초 | 돌리지 않음 |

- **Windows:** 문서와 CI를 합치기 전에 한 번 더 돌렸고 그때도 통과했다(단위 64/64 · 6.0초, 종단 간 30/30 · 97초, 새 `--dir`을 준 데모 PASS · 7.8초). 표의 값은 합친 뒤의 실행이다.
- **Linux:** 두 줄 모두 WSL2 안의 별도 폴더에서 `npm ci`로 설치해 돌렸다. `git clone`으로 받은 것은 아니다. Node 24.11.1 줄은 작업 폴더의 파일을 `.git`과 `node_modules` 없이 새 폴더로 옮긴 것이다. Node 22.21.1 줄은 문서와 CI를 합치기 전의 실행이다.
- **데모:** `PASS · 0 fail · 3 pass · 0 pending`이었다. 시간은 데모가 잰 값이다.
- **패키지 확인** `node .github/scripts/package-smoke.mjs`: 배포하지 않고 설치 경로를 본다.
  - `npm pack`으로 만든 묶음(`@sinsickworks/raven@0.1.2`, 파일 25개)을 빈 프로젝트에 설치했다.
  - 그 프로젝트에서 `npx --no-install raven --version`이 0.1.2였다.
  - `import('@sinsickworks/raven')`에서 `connectControl`, `RavenNode`, `createRelay`, `judge`, `whyNotApplied`, `EXIT`를 찾았다.
  - 설치된 패키지의 `raven init`, `raven up`, `raven status --json`, `raven stop`이 차례로 됐고, 노드는 종료 코드 0으로 끝났다.
  - 묶음에 `test/`, `scripts/`, `evidence/`가 들어 있지 않은 것도 확인한다.
- **돌리지 않은 것:** `npm run repeat`은 0.1.2로 다시 돌리지 않았다. `evidence/repeat.md`와 `evidence/repeat.json`은 0.1.1 때의 기록 그대로다.

**버전 혼합(0.1.1 노드와 0.1.2 노드, 한 번)**
- **환경:** 2026-12-18, Windows 11, Node.js 24.22.2, 기계 한 대. 0.1.1은 태그 `v0.1.1`의 `git archive`로 꺼낸 깨끗한 사본이고, 0.1.2는 릴리스 후보다. 두 노드는 별도 프로세스와 별도 폴더로 띄웠다.
- **짝짓기:** CLI의 코드로 WebRTC 짝을 지었고, 안전 번호가 같았다.
- **주고받기:** 에이전트 자리는 MCP SDK 클라이언트가 맡았다. 합성 메시지를 방향마다 하나씩 보냈다. 둘 다 도착했고, 읽혔고, 반영 보고가 한 번씩 왔다.
- **읽지 않은 반영 보고:** 세 번째 메시지를 0.1.2에서 0.1.1로 보내고, 0.1.1 쪽에서 `inbox` 없이 `apply`를 불렀다. 0.1.1은 그것을 기록했고, 0.1.2 쪽 판정은 기대대로 `pending / applied-without-read`였다.
- **범위:** 한 번의 실행이다. 재연결, 릴레이, 큰 백로그는 버전을 섞어 돌리지 않았다.

### 0.1.2에서 바뀐 동작과 막는 테스트

테스트 이름은 저장소의 것 그대로다. 막는 테스트가 고치기 전 코드에서 실패하는지는 이 기록에서 확인하지 않았다.

1. **같은 세션이 읽지 않은 변경에 결과를 보고할 수 없다**
   - 0.1.1까지는 `apply`와 `skip`이 읽지 않은 변경에도 경고만 붙이고 기록됐다. 0.1.2는 `Read the change through inbox in this session before reporting an outcome.`으로 거부한다.
   - 막는 테스트: 종단 간 "applied twice fails, read and left unhandled fails, skipped with a reason passes" 안의 두 경우(읽기 전, 다른 세션).
2. **읽음 기록이 앞에 없는 반영 보고는 대기다**
   - 0.1.1까지는 경고를 붙인 `pass / applied`였다. 0.1.2는 `pending / applied-without-read`다.
   - 막는 테스트: 단위 "a lone apply receipt cannot prove that an agent read the request".
3. **최근 범위의 `why`가 확인 지점 목록을 본다**
   - 0.1.1까지는 `--since last_link`나 `last_session`이 그 범위에 증거가 생긴 변경만 넣었다. 그래서 오래전에 보내고 읽히지 않은 변경이 최근 확인 지점에 남아 있어도 빠질 수 있었다.
   - 막는 테스트: 단위 "a checkpoint brings older unread and unhandled changes into a recent view"와 "a replayed older checkpoint is not part of the latest session", 종단 간 "the session-restart bug: ..."에 더한 `last_session` 확인.
4. **본문은 저장됐는데 도착 기록이 없는 변경**
   - 노드가 본문을 `changes.jsonl`에 쓴 뒤 도착을 `evidence.jsonl`에 쓰기 전에 멈춘 경우다. 0.1.1까지는 그 변경이 받은편지함에 오르지 않았고, 다시 와도 중복으로 처리됐다. 0.1.2는 시작할 때 도착을 기록한다.
   - 막는 테스트: 종단 간 "a durable body without its arrival record survives restart and redelivery once". 테스트 노드의 파일에 그 상태를 직접 만들어 넣는다. 실제로 그 순간에 프로세스를 죽여 재현한 것은 아니다.
5. **끊긴 마지막 줄 뒤의 기록**
   - 마지막 줄이 줄바꿈 없이 끝난 기록 파일에 덧붙이면, 0.1.1까지는 같은 줄에 이어 붙어 읽을 수 없었다. 0.1.2는 새 줄에서 시작한다.
   - 막는 테스트: 단위 "after a torn or unterminated log entry a new append stays readable".
6. **데모의 `--dir`**
   - 데모는 `--keep` 없이 끝나면 작업 폴더를 지운다. 0.1.1까지는 이미 있는 폴더를 `--dir`로 받았다. 0.1.2는 새 폴더만 받고, 이미 있으면 내용을 건드리지 않고 종료 코드 1로 끝난다.
   - 막는 테스트: 단위 "demo --dir refuses existing paths without changing their contents".

### 제어 소켓 경로 (0.1.2의 첫 커밋 뒤에 고침)

위 "자동 테스트"의 결과는 0.1.2의 첫 커밋(`9bb90b4`)의 것이다. 그 커밋의 CI에서 macOS 작업이 실패했고, 버전을 올리지 않고 고쳤다.

- **증상:** Intel macOS의 CI 작업 두 개가 종단 간 테스트에서 `timed out waiting for seoul to start`로 실패했다. macOS에서 테스트가 실제로 돈 것은 이때가 처음이다.
- **원인:** 유닉스에서 제어 소켓을 프로세스마다 자기 임시 폴더(`os.tmpdir()`)에서 찾았다. 테스트는 노드를 MCP SDK의 기본 환경으로 띄우는데, 이 환경에는 `TMPDIR`이 없다. 그래서 노드는 `/tmp`에 소켓을 만들었고, `TMPDIR`이 있는 쪽은 다른 폴더에서 찾았다. macOS는 `TMPDIR`이 늘 설정되어 있어서 드러났다. Linux와 WSL2는 보통 `TMPDIR`이 없어 둘 다 `/tmp`를 봤다.
- **테스트 밖에서의 뜻:** 에이전트 클라이언트가 `raven mcp`를 `TMPDIR` 없이 띄우고 노드는 `TMPDIR`이 있는 셸에서 돌면, 노드가 돌고 있어도 에이전트는 "not running"을 받는다. 이 경우를 실제 에이전트 클라이언트로 확인하지는 않았다.
- **고친 것:** 유닉스 소켓을 `/tmp/raven-<해시>.sock`으로 고정했다. Windows의 파이프 이름은 그대로다. 노드가 뜰 때 그 경로에 남은 것은 같은 사용자의 소켓이고 연결이 거부될 때만 지운다.
- **막는 테스트:** 단위 2개다.
  - "clients find the same running node when the MCP launcher omits TMPDIR": Windows에서는 고치기 전에도 통과한다. 파이프 이름이 임시 폴더와 무관하기 때문이다.
  - "an ordinary file at the Unix socket path is left alone": Windows에서는 건너뛴다.
- **고치기 전 코드로 재현(Linux):** WSL2 Ubuntu에서 `TMPDIR`을 다른 폴더로 주고 `9bb90b4`를 돌렸다. 두 번 했고 둘 다 CI와 같은 문구(`timed out waiting for seoul to start`)로 실패했다.
  - Node.js 22.21.1: `test/e2e/agents.test.js`가 실패했다. 새 단위 테스트를 고치기 전 `src/ipc.js`로 돌리면 `not-running`으로 실패했다.
  - Node.js 24.11.1: `test/e2e/pairing.test.js`가 4개 모두 실패했다. 같은 커밋에서 `TMPDIR`을 빼면 4개 모두 통과했다.
- **고친 뒤:**

| 환경 | 단위 | 종단 간 | 데모 | 패키지 확인 |
| --- | --- | --- | --- | --- |
| Linux(WSL2) · Node 22.21.1 · `TMPDIR`을 다른 폴더로 | 66/66 · 5.2초 | 30/30 · 50초 | PASS · 3.9초 | 통과 |
| Linux(WSL2) · Node 24.11.1 · `TMPDIR`을 다른 폴더로 | 66/66 · 5.2초 | 30/30 · 49초 | PASS · 6.2초 | 통과 |
| Windows · Node 24.22.2 | 65 통과, 1 건너뜀 · 6.4초 | 30/30 · 101초 | 돌리지 않음 | 돌리지 않음 |

- Linux Node 24.11.1에서는 `TMPDIR` 없이도 단위 테스트가 66/66이었다. Windows의 종단 간 테스트는 Linux 쪽 실행과 같은 시간에 돌려서 앞의 값(87초)보다 길다.
- **macOS에서의 결과:** 고친 커밋(`a6b55de`)의 CI에서 Intel macOS · Node 24 작업이 단위 테스트, 종단 간 테스트, 패키지 확인을 모두 통과했다. macOS에서 통과한 첫 작업이다. 같은 실행의 Intel macOS · Node 22 작업은 단위 테스트 하나에서 실패해 종단 간 테스트까지 가지 못했다(아래 "릴레이 단위 테스트의 시간"). 그 테스트를 고친 커밋(`485f138`)에서는 Node 22 작업과 Node 24 작업이 모두 통과했다. 자세한 것은 "CI 기록"에 있다.
- **올릴 때 주의(유닉스):** 이전 버전 노드는 소켓을 자기 임시 폴더에 둔다. 그 폴더가 `/tmp`가 아니면 새 버전의 `raven stop`과 `raven status`는 그 노드를 찾지 못하고, `raven up`은 같은 폴더로 두 번째 노드를 띄운다. 이전 노드는 그 버전의 명령으로, 그 노드를 띄운 환경에서 먼저 멈춘다. 멈추지 않고 올리는 경우는 실제로 돌려 보지 않았고 코드를 읽어 적었다. 먼저 멈추고 올리는 경우는 아래처럼 한 번 돌렸다.

**0.1.1에서 0.1.2로 올리기(Linux, 한 번)**
- **환경:** WSL2 Ubuntu, Node.js 22.21.1, 기계 한 대. 셸에 `TMPDIR`을 다른 폴더로 주었다.
- **올리기 전:** 0.1.1 노드 두 개를 짝지었고, 합성 작업 하나를 읽지 않은 채로 남겼다. 두 노드를 0.1.1의 CLI로 멈췄다.
- **올린 뒤:** 같은 두 노드 폴더로 0.1.2를 띄웠다. 0.1.2는 `a6b55de`에서 `npm pack`으로 만든 묶음이다. 클라이언트 쪽에서는 `TMPDIR`을 뺐다.
- **결과:** 두 노드의 안전 번호가 같았고, 읽지 않은 작업이 받은편지함에 그대로 있었다. 코드로 다시 연결한 뒤 제어 연결로 그 작업을 읽고 반영을 보고했고, 보낸 쪽 판정은 `pass`였다.
- **범위:** 한 번의 실행이다. macOS에서는 하지 않았다. 에이전트 자리는 MCP 클라이언트가 아니라 제어 연결을 직접 부르는 프로그램이 맡았다.

### 릴레이 단위 테스트의 시간 (테스트만 고침)

- **증상:** `a6b55de`의 CI에서 Intel macOS · Node 22 작업이 단위 테스트 "expired mailboxes give back their slots, though nobody polls them"에서 실패했다. 꽉 찬 릴레이가 503으로 거절해야 하는 자리에서 202를 받았다.
- **원인:** 테스트의 시간 가정이다. 덩어리 수명을 200ms로 두고 우편함 50개를 HTTP 요청으로 하나씩 채우는데, 그 러너에서는 채우는 데 약 480ms가 걸렸다. 다 채우기 전에 앞의 덩어리가 만료되어 자리가 났다. 릴레이 코드의 결함이 아니다.
- **고친 것:** 테스트 2개만 바꿨다. `src/`는 바뀌지 않았다. 시계(`Date.now`)를 테스트가 쥐고, 다 채운 뒤에 만료 1ms 전과 만료 시점으로 옮겨 확인한다. 바이트 한도 테스트는 이미 있는 우편함을 실제로 채운 뒤 그 우편함도 거절되는지 본다.
- **고친 뒤:**

| 환경 | 단위 `npm test` | `test/unit/relay.test.js`만 |
| --- | --- | --- |
| Linux(WSL2) · Node 22.21.1 · `TMPDIR`을 다른 폴더로 | 66/66 | 9/9 (네 번) |
| Linux(WSL2) · Node 24.11.1 · `TMPDIR`을 다른 폴더로 | 66/66 | 9/9 (세 번) |
| Windows · Node 24.22.2 | 65 통과, 1 건너뜀 | 9/9 (다섯 번) |

- 위 표의 로컬 실행에서는 종단 간 테스트를 다시 돌리지 않았다. 테스트 파일 하나만 바뀌었다.
- **macOS에서의 결과:** 고친 커밋(`485f138`)의 CI에서 Intel macOS의 Node 22 작업과 Node 24 작업이 모두 통과했다. 두 작업 모두 단위 66/66, 종단 간 30/30이었고 패키지 확인도 통과했다. 작업 링크는 "CI 기록"에 있다.

### 실제 에이전트 클라이언트 실행 (0.1.1로 한 번)

0.1.2로 한 실행이 아니다. 0.1.1(커밋 `d089dc9`)로 2026-12-18에 한 번 한 실행의 요약이다.

- **환경:** Windows PC 한 대. Raven 0.1.1 노드 두 개를 별도 프로세스로 띄워 WebRTC로 직접 연결했다(링크 1). 두 노드의 안전 번호가 같았다.
- **에이전트:**
  - 한쪽은 Codex 세션이다. MCP SDK 클라이언트(Node.js)를 거쳐 Raven 도구를 불렀다.
  - 다른 쪽은 Claude Code 2.1.351이다. 별도 세션에서 Raven MCP 도구를 불렀다(`inbox`, `send`, `apply`, `checkpoint`, `wait`).
- **한 일:** 2회 왕복, 메시지 4건이다. 첫 메시지에 확인 번호와 숫자 두 개를 넣었고, 덧셈 문제와 답을 주고받았다.
- **기록:** 메시지 4건 모두 보냄, 도착, 읽음, 반영 보고가 한 번씩이었고 판정은 `pass`였다. 중복 도착은 없었다.
- **잠깐 읽지 않음으로 남은 한 건:** 한쪽 에이전트가 확인 지점을 찍기 약 1초 전에 네 번째 메시지가 도착했다. 그 확인 지점에는 이 메시지가 읽지 않음 1건으로 올랐다. 그 뒤 읽고 반영을 보고했고, 마지막 확인 지점은 양쪽 모두 읽지 않음 0, 처리하지 않음 0이었다.
- **여기서 '반영'의 뜻:** 에이전트가 메시지에 답하고 확인했다는 보고다. 파일을 고치거나 검사한 일은 없었다.
- **하지 않은 것:**
  - 서로 다른 두 기계, 서로 다른 네트워크, NAT, STUN.
  - 되풀이. 한 번의 실행이다.
  - 세션 재시작, 노드 재시작, 끊김 같은 장애 상황.
- **원자료:** 대화 원문과 세부 시각이 든 기록은 이 저장소에 넣지 않았다. 그래서 이 요약은 저장소만으로는 대조할 수 없다.

### CI 기록

`.github/workflows/ci.yml`은 0.1.1 때 처음 돌았다. 아래 표의 마지막 네 줄이 0.1.2의 커밋이다. 표에 없는 커밋의 결과는 저장소의 [Actions 화면](https://github.com/sinsickworks/crowstamp/actions)에서 본다.

| 실행 | 커밋 | Ubuntu · Windows(Node 22, 24) | macOS arm64(`macos-latest`) | macOS Intel(`macos-15-intel`) |
| --- | --- | --- | --- | --- |
| [49939448434](https://github.com/sinsickworks/crowstamp/actions/runs/49939448434) (push, 두 번 시도) | `b20fa7d` | 4개 작업 모두 성공 | 2개 작업 모두 취소 | 없음 |
| [50031767694](https://github.com/sinsickworks/crowstamp/actions/runs/50031767694) (push) | `d089dc9` | 4개 작업 모두 성공 | 2개 작업 모두 취소 | 없음 |
| [50023169616](https://github.com/sinsickworks/crowstamp/actions/runs/50023169616) (pull request) | `526d2a5` | 작업이 만들어지지 않음 | 작업이 만들어지지 않음 | 없음 |
| [50109008939](https://github.com/sinsickworks/crowstamp/actions/runs/50109008939) (push) | `9bb90b4` (0.1.2의 첫 커밋) | 4개 작업 모두 성공, 패키지 확인 포함 | 2개 작업 모두 취소 | 2개 작업 모두 종단 간 테스트에서 실패 |
| [50112173900](https://github.com/sinsickworks/crowstamp/actions/runs/50112173900) (push, 두 번 시도) | `a6b55de` (제어 소켓 경로를 고친 커밋) | 4개 작업 모두 성공, 패키지 확인 포함 | 두 번 모두 2개 작업 취소 | 첫 시도: 2개 작업 모두 취소. 두 번째 시도: Node 24 성공, Node 22는 단위 테스트에서 실패 |
| [50120033781](https://github.com/sinsickworks/crowstamp/actions/runs/50120033781) (push) | `485f138` (릴레이 단위 테스트를 고친 커밋) | 4개 작업 모두 성공, 패키지 확인 포함 | 2개 작업 모두 취소 | 2개 작업 모두 성공: [Node 22](https://github.com/sinsickworks/crowstamp/actions/runs/50120033781/job/154539447684), [Node 24](https://github.com/sinsickworks/crowstamp/actions/runs/50120033781/job/154539447630) |
| [50121281174](https://github.com/sinsickworks/crowstamp/actions/runs/50121281174) (push) | `3aeacd7` (태그 `v0.1.2`. 앞 커밋에서 문서만 바뀌었다) | 4개 작업 모두 성공 | 2개 작업 모두 취소 | 2개 작업 모두 성공 |

- **arm64 macOS 작업:** 이 표의 push 실행 모두에서 한 단계도 돌지 못하고 취소됐다. GitHub가 러너를 배정하지 못했다. 테스트가 실패한 것이 아니라 돌지 못한 것이다. 이 표의 어떤 실행에서도 arm64 macOS에서는 테스트가 돌지 않았다.
- **Intel macOS 작업:**
  - `9bb90b4` 실행에서 처음으로 macOS 러너를 받았다. Node 22와 24 작업 모두 `npm test`는 통과했고 `npm run test:e2e`에서 실패했다. 원인과 고친 내용은 위 "제어 소켓 경로"에 있다.
  - `a6b55de` 실행의 첫 시도에서는 Intel 작업도 러너를 받지 못하고 취소됐다. Intel 러너도 늘 배정되는 것은 아니다.
  - 두 번째 시도에서 Node 24 작업이 모든 단계를 통과했다: 단위 테스트, 종단 간 테스트, 패키지 확인. macOS에서 통과한 첫 작업이다.
  - 같은 시도의 Node 22 작업은 `npm test`에서 실패했고, 그래서 종단 간 테스트는 돌지 않았다. 원인과 고친 내용은 위 "릴레이 단위 테스트의 시간"에 있다.
  - `485f138` 실행에서 Node 22 작업과 Node 24 작업이 모두 모든 단계를 통과했다. 두 작업의 로그에서 단위 66/66, 종단 간 30/30, 패키지 확인(파일 25개 묶음 설치, `raven --version`, `up`, `status`, `stop`)을 확인했다.
- **실행 전체의 결과:** 이 표의 실행은 모두 `failure`로 표시된다. 0.1.1 때의 push 실행 둘은 arm64 macOS 작업 때문이다. `9bb90b4`와 `a6b55de`의 실행에는 Intel macOS 작업의 실패가 있다. `485f138`과 `3aeacd7`의 실행은 Ubuntu, Windows, Intel macOS의 여섯 작업이 모두 성공했는데도 `failure`로 표시된다. arm64 작업 둘이 러너를 받지 못해 취소됐고, `continue-on-error`를 주었어도 이 취소가 실행을 실패로 만들었다. pull request 실행은 작업이 하나도 만들어지지 않은 채 `failure`로 끝났다. GitHub는 "워크플로 파일 문제일 가능성이 있다"고만 표시한다. 같은 워크플로 파일이 push 실행에서는 돌았고, 원인은 확인하지 않았다. 이 기록은 실행 전체의 표시가 아니라 작업별 결과를 근거로 삼는다.
- **0.1.2에서 바꾼 것:**
  - Intel macOS 러너(`macos-15-intel`)를 행렬에 더했다. 이 작업이 통과해야 실행이 통과한다.
  - arm64 macOS 작업은 행렬에 남기고 `continue-on-error`를 주었다. 실행 전체를 실패로 만들지 않게 하려는 것이었는데 그렇게 되지 않았다. 러너를 받지 못해 취소된 작업은 여전히 실행을 `failure`로 만든다(위 "실행 전체의 결과"). 작업 자체의 결과는 그대로 보인다.
  - 모든 작업이 테스트 뒤에 위 "패키지 확인"을 돌린다.

### 링크 프레임 순서 (알려진 문제, 고치지 않음)

- **증상:** 단위 테스트 "a message the data channel queues counts as sent, and every one arrives in order"(`test/unit/link.test.js`)가 가끔 실패한다. 약 60KB 프레임 60개를 한꺼번에 보내면, 받는 쪽에서 순서가 바뀌어 나오는 실행이 있다.
- **CI에서:** 커밋 `30346a2`의 Ubuntu · Node.js 22.23.5 [작업](https://github.com/sinsickworks/crowstamp/actions/runs/50125246219/job/154557738401)이 이 테스트에서 실패했다. 60개가 모두 도착했고, 19가 18보다 먼저, 23과 24가 22보다 먼저 나왔다. `30346a2`는 태그 `v0.1.2`(`3aeacd7`)에서 문서와 워크플로 주석만 바뀐 커밋이다. 소스와 테스트는 배포된 0.1.2와 같다.
- **로컬 재현:** 2026-12-18, WSL2 Ubuntu, Node.js 22.21.1, 별도 폴더에 `npm ci`로 설치한 같은 소스로 했다. `node --test test/unit/link.test.js`를 프로세스를 새로 띄워 50번 차례로 돌렸고, 45번 통과하고 5번 실패했다. 실패한 실행에서는 순서가 바뀌어 있었다(예: 7이 6보다 먼저).
- **조건:** 합성 데이터다. 기계 한 대에서 `Link` 두 개를 직접 이었고, 노드 전체나 릴레이를 거치지 않았다. 한 번에 약 3.6MB를 보낸다.
- **모르는 것:** 원인을 밝히지 못했다. 프레임이 없어진 사례는 보지 못했지만, 없어지지 않는다는 증거도 없다. 메시지가 훨씬 적고 작은 보통의 사용에서 일어나는지는 확인하지 않았다.
- **앞의 기록:** 같은 테스트가 위 "자동 테스트"와 "CI 기록"의 실행에서는 통과했다. 그 결과는 그대로다. 다만 이 테스트는 같은 소스에서도 실행마다 결과가 다를 수 있다.
- **고치지 않았다:** 코드와 테스트는 그대로다. 조사는 [ROADMAP.md](ROADMAP.md)의 첫 항목이다.
- **그 뒤:** 0.1.3(배포 전)에서 링크가 상대 `hello`를 기다린 뒤에 보내도록 바꿨다. 위 0.1.3 기록에 있다. 이 0.1.2 항목은 당시의 기록으로 둔다.

### npm 배포와 설치 확인

- **배포:** 0.1.2가 2026-12-18 03:13에 [`@sinsickworks/raven`](https://www.npmjs.com/package/@sinsickworks/raven)으로 배포됐고, `latest`가 0.1.2다.
- **내용 대조:** 로그인 없이 레지스트리에서 받은 묶음(69,305바이트, 파일 25개)은 태그 `v0.1.2`의 커밋(`3aeacd7`)을 `npm pack`으로 묶은 것과 바이트 단위로 같았다. SHA-512가 같다.
- **레지스트리에서 설치(Windows):** Node.js 24.22.2, 빈 캐시에서 설치했다. `raven --version`이 0.1.2였고, 라이브러리 내보내기, `init`, `up`, `status`가 됐다. MCP로는 초기화, 도구 목록(9개), `status` 도구 호출이 됐다.
- **레지스트리에서 설치(Linux):** WSL2 Ubuntu, Node.js 22.21.1, 빈 캐시에서 설치했다. `raven --version`이 0.1.2였고 `init`이 됐다. 설치된 `src/ipc.js`의 SHA-512가 저장소의 것과 같았다.
- **태그로 설치:** `npm install -g github:sinsickworks/raven-mcp#v0.1.2`를 Windows의 임시 prefix에 설치했다. 파일 25개가 놓였고 `raven --version`, `init`, `up`, `status`, `stop`이 됐다.
- **범위:** 설치와 시작을 본 것이다. 테스트는 패키지에 들어 있지 않아서, 설치한 패키지로 테스트 전체를 돌린 것은 아니다. Linux에서는 버전과 `init`까지만 봤다. macOS에서는 설치해 보지 않았다.

### 검증하지 않은 범위(0.1.2)

- **실제 네트워크:** 서로 다른 두 기계 사이. 실제 NAT와 STUN 서버 경유. 지금까지의 모든 실행은 기계 한 대에서 했다.
- **실제 에이전트:** 위 한 번의 실행 말고는 없다. 0.1.2로는 실제 에이전트 클라이언트를 붙여 보지 않았다.
- **실행 환경:**
  - macOS는 CI의 Intel 러너(`macos-15-intel`)에서만 돌았다. 커밋 `485f138`에서 Node 22 작업과 Node 24 작업이 통과했다(위 "CI 기록"). 확인하지 않은 것은 다음과 같다.
    - arm64 macOS(Apple 실리콘): 위 표의 어떤 실행에서도 테스트가 돌지 않았다.
    - 실제 Mac에서 사람이 설치해 쓰는 것: 이 기록에 없다. 로컬 macOS 실행도 없다.
    - macOS의 CI 실행은 한 기계 안의 테스트다. 두 기계 사이의 연결을 본 것이 아니다.
  - Linux는 로컬에서는 WSL2 안에서만 돌렸다. CI의 Ubuntu는 `485f138`에서 Node 22 작업과 Node 24 작업이 통과했다.
  - Windows의 Node 22는 로컬에서 돌리지 않았다. CI에서는 `485f138`에서 통과했다.
- **버전 혼합:** 위의 한 번뿐이고 Windows에서 했다. 0.1.0 노드와 0.1.2 노드, 버전이 섞인 재연결과 릴레이는 돌리지 않았다. 노드 사이의 형식을 다루는 파일(`src/frames.js`, `src/protocol.js`, `src/link.js`, `src/codes.js`)은 0.1.2에서 바뀌지 않았다. `src/ipc.js`는 유닉스 소켓의 경로와 남은 소켓 처리만 바뀌었고 핸드셰이크는 그대로다. 유닉스에서 이전 버전 노드를 그대로 둔 채 올리는 경우는 돌려 보지 않았다(위 "제어 소켓 경로"의 주의).
- **설치:**
  - npm 레지스트리에서 설치하는 경로는 위 "npm 배포와 설치 확인"에 적은 범위까지 확인했다. macOS에서의 설치와, Linux에서 `init` 뒤의 동작은 확인하지 않았다.
  - GitHub에서 설치하는 경로는 Windows에서만 확인했다. Node.js 24.22.2에서 GitHub의 커밋 `9bb90b4`와 `a6b55de`를 각각 임시 prefix에 `npm install -g`로 설치했다. 두 번 모두 설치된 파일 25개가 줄바꿈을 맞춘 뒤 저장소의 것과 같았고, `init`, `up`, `status`, `stop`이 됐다. 태그 `v0.1.2`로 설치한 것은 위 "npm 배포와 설치 확인"에 있다. Windows가 아닌 곳에서는 해 보지 않았다.
  - 에이전트 클라이언트 설정에서 `"command": "raven"`으로 띄우는 형태.
- **링크 프레임 순서:** 원인과, 보통의 사용에 미치는 영향을 확인하지 않았다(위 "링크 프레임 순서").
- **장애 재현:** 4번은 파일에 상태를 만들어 넣어 확인했다. 쓰는 도중에 프로세스나 기계가 멈추는 경우를 실제로 일으켜 보지는 않았다.
- **0.1.1의 "검증하지 않은 범위"** 가운데 제어 연결 이름, 릴레이, Windows의 파일 잠금, 장기 실행 항목은 그대로 남아 있다.

## 0.1.1 (2026-12-17)

### 환경

- **기계:** 한 대다. Windows 11 Pro(10.0.26300, x64)와, 같은 기계의 WSL2에 있는 Linux(Ubuntu 24.04, 커널 5.15)에서 돌렸다.
- **런타임:** Node.js 24.22.2(npm 11.19.1)와 Node.js 22.24.0(npm 10.9.9)
- **의존성:** 0.1.0과 같다. node-datachannel 0.33.7(libdatachannel), MCP SDK 2.5.0(server·client), zod 4.6.7
- **대상:** 커밋 `9487bee`. 그 뒤의 커밋은 문서, 반복 실행 기록, 패키지에 넣는 파일 목록만 바꾼다.
- **방식:** 0.1.0과 같다.
  - 기계 한 대에서 노드를 별도 프로세스와 별도 폴더로 띄웠다.
  - 연결은 실제 WebRTC로 맺었다. 호스트 후보만 썼다.
  - 릴레이는 루프백에서 띄웠고, 에이전트는 공식 MCP SDK 클라이언트로 대신했다.
  - 테스트는 외부와 통신하지 않았고, 본문은 모두 합성 데이터다. 새로 받은 저장소에 의존성을 설치할 때만 npm 레지스트리에 접속했다.

### 결과

| 환경 | 단위 `npm test` | 종단 간 `npm run test:e2e` | 데모 `npm run demo` |
| --- | --- | --- | --- |
| Windows · Node 24.22.2 | 59/59 · 6.3초 | 29/29 · 104초 | PASS · 10.4초 |
| Windows · Node 22.24.0 · 새로 받은 저장소 | 59/59 · 6.2초 | 29/29 · 101초 | PASS · 8.3초 |
| Linux · Node 24.22.2 · 새로 받은 저장소 | 59/59 · 5.9초 | 29/29 · 69초 | PASS · 5.0초 |
| Linux · Node 22.24.0 · 새로 받은 저장소 | 59/59 · 5.5초 | 29/29 · 53초 | PASS · 4.1초 |

- **단위 테스트:** 네 환경 모두 `test-results/` 폴더가 없는 상태에서 돌렸다.
- **새로 받은 저장소:** `git clone` 뒤 `npm ci`로 설치했다. Windows 쪽은 Windows용 Git의 기본 설정(`core.autocrlf=true`)으로 받아 줄바꿈이 CRLF인 상태였다.
- **데모:** 네 환경 모두 `PASS · 0 fail · 3 pass · 0 pending`이었다. 시간은 데모가 잰 값이다.
- **시간:** Windows · Node 24는 두 번 돌렸고 둘 다 통과했다. 표의 값은 다른 실행과 겹치지 않은 두 번째다. Linux · Node 24는 Windows의 첫 번째 실행과 같은 시간에 돌려서 Node 22 줄보다 길다.

| 묶음 | 명령 | 결과 | 시간 |
| --- | --- | --- | --- |
| 반복 | `npm run repeat -- 20` | 20회 모두 기대대로, 편차 0 | 회당 8.8~40.7초(중앙값 9.9초) |
| 버전 혼합 | 0.1.0 노드와 0.1.1 노드(아래) | 기대대로 | - |
| 상태 저장 반복 | 아래 11번의 반복 | 저장 32,000회, 실패 0 | 282초 |

- **이 세 묶음:** Windows · Node 24.22.2에서 `9487bee`의 코드로 돌렸다.
- **반복 실행:** 회차별 표는 `evidence/repeat.md`, 원자료는 `evidence/repeat.json`에 있다.
  - 한 회가 40.7초였고 나머지는 8.8~16.5초였다. 20회 모두 결과는 기대대로였다. 느린 회의 원인은 찾지 못했다.
  - 그 뒤 데모만 30번 더 돌렸을 때는 8.7~11.3초였고 모두 PASS였다.
  - 0.1.0 때의 기록(중앙값 6.9초)보다 길지만 코드 때문은 아니다. 같은 시간에 0.1.0(`main`)과 번갈아 8번씩 재면 0.1.0이 9.1~12.8초, 0.1.1이 9.2~10.3초였다.

**버전 혼합.** 0.1.0은 `main` 브랜치를 내보내 같은 의존성으로 띄웠다.
- **0.1.1 CLI로 0.1.0 노드를 다룰 때:**
  - `raven status`와 `raven stop`은 종료 코드 3과 "could not prove that it is this Raven node"로 끝난다.
  - 0.1.1 MCP 어댑터의 연결은 `unverified-node`로 끝난다.
  - 같은 폴더에서 0.1.1 `raven up`은 "A Raven node is already running for this home."으로 끝난다.
  - 0.1.0 노드는 0.1.0 CLI의 `raven stop`으로만 멈췄다.
- **0.1.0 CLI와 클라이언트로 0.1.1 노드를 다룰 때:** "The node refused the control token."(종료 코드 3)으로 끝난다.
- **0.1.0 노드와 0.1.1 노드 사이:**
  - 0.1.0이 초대하고 0.1.1이 받아 짝을 지었다. 안전 번호가 같았다.
  - 양쪽에서 변경을 하나씩 보냈다. 받는 쪽 에이전트가 반영하자 두 변경 모두 `pass/applied`였다.
  - 양쪽이 번갈아 코드로 다시 연결했다(링크 2, 3). 그 뒤에도 판정이 그대로였고, 새로 보낸 변경이 도착했다.
  - 양쪽 증거 기록에 `frame-rejected`와 `internal-error`가 없었다.

### 0.1.1에서 고친 결함과 재현 방법

재현에 쓴 스크립트는 저장소 밖에 두었다. "막는 테스트"는 따로 적지 않았으면 고치기 전 코드에서 실패하는 것을 확인했다.

1. **새로 받은 저장소에서 `npm test` 실패**
   - 재현: `test-results/`가 없으면 저장 테스트 2개가 임시 폴더를 만들지 못해(ENOENT) 30개 중 28개만 통과했다.
   - 막는 테스트: 위 결과 표의 단위 테스트 줄.
2. **상대 시계가 뒤로 가면 거짓 실패**
   - 재현: 판정기에 증거를 직접 넣었다. 상대가 확인 지점 뒤에 받은편지함을 읽었는데, 그 사이 상대 시각이 3초 거꾸로 갔다. 판정은 `fail / unread-at-checkpoint`였다. 고친 뒤에는 `pending / read-awaiting-outcome`이다.
   - 막는 테스트: 단위 테스트 2개. 시계가 뒤로 가는 경우와, 시각이 같아 동기화 순서에 휘둘리던 경우다.
3. **릴레이가 한 번 차면 계속 거절**
   - 재현: 덩어리 수명이 200ms이고 우편함 한도가 50인 릴레이에 우편함 50개를 채웠다. 모든 덩어리가 만료된 1초 뒤와 3초 뒤에도 새 우편함은 503이었다. 고친 뒤에는 202다.
   - 막는 테스트: 단위 테스트 2개. 만료된 우편함이 자리를 돌려주는 것과, 보관 바이트 한도다.
4. **끊긴 짝짓기에서 빠져나올 수 없음**
   - 재현: 초대를 받은 쪽이 회신 코드를 만든 뒤 초대한 노드를 다시 시작했다. 그러자 회신, 새 초대("Already paired"), 재연결 제안 코드("not paired")가 모두 거부되었다. 고친 뒤에는 새 초대로 다시 짝이 지어진다.
   - 막는 테스트: 종단 간 테스트 2개, 단위 테스트 2개.
5. **백로그가 큰 뒤 다시 연결해도 대기 중인 변경이 나가지 않음**
   - 재현: 읽지 않은 변경 130개와 확인 지점 50개를 쌓고, 연결을 끊은 동안 변경 하나를 대기시킨 뒤 다시 연결했다. 그 변경은 `queued`로 남았고, 노드 출력에 잡히지 않은 콜백 예외가 찍혔다. 대조군(5개, 3개)은 정상이었다. 고친 뒤에는 둘 다 `arrived-awaiting-read`다.
   - 막는 테스트: 종단 간 테스트 2개와 프레임 단위 테스트 3개.
     - 백로그 종단 간 테스트는 고치기 전 코드에서 24.8초 만에 시간 초과로 실패했다.
     - 프레임 단위 테스트는 새 모듈을 쓰므로 고치기 전 코드에서는 돌릴 수 없다.
     - 링크가 열릴 때 한 단계가 실패하는 종단 간 테스트는 새 장애 주입(`fail-sync`)을 쓰므로 고치기 전 코드에서 돌리지 않았다.
6. **큰 동기화 뒤 재전송이 첫 줄 세운 메시지에서 멈춤**
   - 재현: 장애 중에 변경 20개를 대기시키고, 큰 동기화 뒤에 다시 연결했다. 1개만 도착하고 19개는 `queued`로 남았다. 고친 뒤에는 20개가 모두 도착한다.
   - 원인: libdatachannel의 `sendMessage`는 메시지를 줄 세우면 false를 돌려준다. 검토에서 `749897c`로 잰 값은 60KB 메시지 40개에 true 27번, false 13번이었고, 40개 모두 도착했다.
   - 막는 테스트: 단위 테스트 1개. 링크 두 개를 이 프로세스 안에서 루프백으로 잇고, 60KB 프레임 60개를 한꺼번에 보낸다. 예전 반환값으로 되돌리면 실패한다.
7. **0.1.0 클라이언트가 제어 토큰을 아무에게나 보냄**
   - 재현: 제어 연결 이름에서 기다리는 가짜 리스너가 0.1.0 클라이언트의 첫 줄로 토큰을 받았다. 고친 뒤 가짜 리스너가 받는 것은 nonce뿐이다.
   - 영향: 노드가 뜨기 전에 이름을 차지한 다른 로컬 사용자의 프로세스는 그 사람의 CLI와 에이전트의 MCP 어댑터에게 노드인 척할 수 있었다.
     - 두 클라이언트는 그 프로세스에 토큰과 호출을 보냈다. 호출에는 에이전트가 보낸 모든 변경의 본문이 들어 있었다.
     - 그 프로세스의 답을 노드의 답으로 받았다. 에이전트에게 지어낸 받은편지함을, 사람에게 지어낸 상태와 판정을 줄 수 있었다.
     - 이름이 차지된 동안 진짜 노드는 뜨지 못했다("already running").
   - 진짜 노드에 무엇을 보내는 것은 기본 권한에서 막혀 있다. 검토에서 읽은 권한은 다음과 같다. 다른 사용자 계정으로 실제로 해 보지는 않았다.
     - Linux: 소켓은 `/tmp`에 `srwxr-xr-x`, 노드 폴더는 `drwx------`, 토큰은 `-rw-------`다. 다른 사용자는 소켓에 쓸 수 없어서 연결하지 못한다.
     - Windows: 파이프 ACL은 노드 사용자, Administrators, SYSTEM에 모든 권한을, Everyone과 ANONYMOUS LOGON에는 읽기만 준다. 다른 일반 사용자는 쓸 수 없다.
     - macOS는 확인하지 않았다.
   - 0.1.1에서 남은 것: 이름은 여전히 차지될 수 있다. 그러면 노드는 뜨지 못하고 클라이언트는 그 상대와 말하지 않는다. 토큰이 없는 프로세스는 노드인 척할 수도 무엇을 알아낼 수도 없다.
   - 막는 테스트: 단위 테스트 4개(가짜 리스너, 틀린 토큰, 시간 제한, 엿본 증명)와 고쳐 쓴 저장 테스트 1개.
8. **응답하지 않는 리스너 앞에서 클라이언트가 끝없이 기다림**
   - 재현: 연결을 받고 아무 말도 하지 않는 리스너 앞에서 12초가 지나도 기다렸다. 고친 뒤에는 5초 뒤 `not-answering`으로 끝난다.
   - 막는 테스트: 단위 테스트 1개.
   - 타이머가 프로세스를 붙잡지 않는지 보는 단위 테스트도 1개 있다. 이 테스트는 고치기 전 코드에서도 통과한다. 그때는 타이머가 없었다.
9. **토큰 없는 한 줄로 노드 프로세스가 끝남**
   - 0.1.0: 제어 연결을 열 수 있는 로컬 프로세스가 토큰 없이 한 줄로 노드를 끝낼 수 있었다. 첫 줄 JSON `null` 하나로 끝났다(검토에서 `main`으로 확인).
   - 핸드셰이크 커밋(`e5e1207`)만으로는 막히지 않았다. nonce 줄 다음에 증명 자리에 자기 `toString`을 가진 객체를 보내면, 토큰 없이 노드의 제어 서버를 띄운 프로세스가 종료 코드 1로 끝났다. 토큰을 가진 클라이언트가 핸드셰이크 뒤 JSON `null`을 보내도 실제 `raven up` 프로세스가 끝났다.
   - 0.1.1 전체로는 막혔다. 증명은 양쪽 모두 문자열일 때만 따진다(노드 `42a9ea0`, 클라이언트 `948dd18`). 객체가 아닌 줄과 줄 처리 중 예외는 그 연결만 끊는다(`42a9ea0`). 노드는 계속 응답한다.
   - 막는 테스트: 단위 테스트 3개.
     - "nothing a client sends ends the node ...": 핸드셰이크 뒤 `null`, `[]`, `5`, `"x"`와 핸드셰이크 전 객체 증명.
     - "the node counts a client proof only when it is a string ...": 노드 쪽. 배열에 넣은 맞는 증명, 객체, 숫자, `true`, `null`은 `unauthorized`로 거부되고, 세션을 여는 중 예외가 나도 그 연결만 끊긴다. `948dd18`와 `e5e1207`에서는 배열에 넣은 증명이 받아들여져 실패한다.
     - "a client counts the node proof only when it is a string ...": 클라이언트 쪽. 같은 값들에 `unverified-node`를 내고 nonce 말고는 아무것도 보내지 않는다. `e5e1207`의 클라이언트로는 이 테스트가 20초 시간 초과로 실패한다.
10. **0.1.1 개발 중에 잡은 것**
    - **같은 라벨의 다른 노드:** `raven forget` 뒤 같은 라벨의 다른 노드와 짝을 지을 수 있었다. 그 노드의 첫 변경들은 남아 있던 변경의 중복으로 처리되어 에이전트에게 가지 않았다. 지금은 그런 짝짓기를 거부하고, 다른 노드의 ID로 온 변경은 `change-id-taken`으로 거부한다. 막는 테스트는 단위 테스트 1개와 종단 간 테스트 1개다.
    - **가짜 리스너에 의한 클라이언트 종료:** 가짜 리스너가 증명 자리에 객체를 답하면 CLI와 MCP 어댑터가 예외로 끝났다. 지금은 `unverified-node` 오류가 난다.
    - **끝나지 않는 호출:** 핸드셰이크 뒤 노드의 답을 읽다가 예외가 나면(예: 텍스트로 바꿀 수 없는 오류 문구), 연결은 끊겼지만 그 호출은 끝나지 않았다. 클라이언트에 예외 처리를 넣은 `948dd18`부터 생겼다. 지금은 `closed`로 끝난다. 위 클라이언트 쪽 단위 테스트가 막고, 고치기 전 코드에서는 호출이 3초 안에 끝나지 않아 실패한다.
    - **릴레이 타이머 테스트:** 릴레이를 닫는 경우를 실제로는 돌리지 않고 있었다. 고쳤다.
11. **Windows에서 상태 파일 저장이 가끔 실패함**
    - 발견: 이 수정 전 커밋(`c9ae65d`)의 Windows 종단 간 실행 한 번이 28/29였다. "a peer that is offline is pending ..." 테스트에서 `send`가 "The tool failed unexpectedly. Nothing was sent."로 끝났다. 같은 커밋의 Linux 실행 두 번은 29/29였다.
    - 원인: 저장소는 `state.json` 같은 파일을 임시 파일에 쓴 뒤 이름을 바꿔 덮어쓴다. Windows는 다른 프로그램이 파일을 잡고 있는 몇 밀리초 동안 이 이름 바꾸기를 `EPERM`으로 거부한다. 0.1.0도 같은 코드다.
    - 재현: 노드를 프로세스 안에 띄우고 "에이전트 연결을 열고(세션 시작이 상태를 저장한다) 꺼져 있는 상대에게 변경을 보내기(다시 저장한다)"를 되풀이했다.
      - 6,000회(저장 12,000회) 가운데 한 번 `rename`이 `EPERM`으로 실패했고, 그 연결이 끊겼다.
      - 노드를 별도 프로세스로 띄운 같은 반복에서는 1,500회 가운데 한 번 연결이 끊겼다.
    - 고친 뒤: Windows에서 `EPERM`, `EACCES`, `EBUSY`면 짧게 기다렸다 다시 시도한다. 최대 10번이고, 기다림은 합쳐 0.9초 이내다.
      - 연결 하나에 변경을 3개씩 보내는 같은 반복을 8,000회(저장 32,000회) 돌렸다. 파일 시스템이 이름 바꾸기를 2번 거부했고, 모두 다시 시도해서 성공했다.
      - 클라이언트가 본 실패는 0이었고, 임시 파일은 남지 않았다.
    - 막는 테스트: 단위 테스트 4개. 이름 바꾸기와 기다림을 바꿔 끼워 실패를 흉내 낸다.
      - 고치기 전 동작에서는 2개가 실패하고, 1개는 "임시 파일이 남지 않는다"는 확인에서만 실패한다.
      - 나머지 1개(바로 성공하면 기다리지 않는다)는 고치기 전에도 통과한다.

### 검증하지 않은 범위(0.1.1)

- **실제 네트워크:** 서로 다른 네트워크에 있는 두 기계 사이. 실제 NAT와 STUN 서버 경유.
- **실제 에이전트:** 실제 LLM 에이전트 클라이언트에 MCP로 붙이는 것.
- **실행 환경:**
  - macOS.
  - Linux는 WSL2 안에서만 돌렸다.
- **CI:** 워크플로(`.github/workflows/ci.yml`)는 이 기록 시점까지 한 번도 돌지 않았다.
- **제어 연결 이름:**
  - 실제 다른 사용자 계정이 이름을 차지하는 경우. 같은 사용자의 프로세스로만 확인했다. 가짜 리스너를 쓴 단위 테스트(Windows와 Linux)와, 0.1.0 노드가 이름을 쥐고 있는 버전 혼합 실행(Windows)이다.
  - 다른 사용자가 진짜 노드의 소켓이나 파이프에 쓸 수 없다는 것. 권한을 읽어 확인했을 뿐이다.
  - macOS의 소켓과 폴더 권한.
- **릴레이:**
  - 공개된 호스트에서 운영하는 것.
  - 기본 바이트 한도(64MiB)까지 실제로 차는 경우. 테스트는 3,000바이트 한도로 돌렸다.
  - 짝을 푼 상대가 릴레이로 보낸 덩어리. 짝이 아닌 노드의 덩어리를 무시하는 기존 경로를 쓰지만, 따로 테스트하지 않았다.
- **설치:** GitHub에서 설치하는 경로(`npm install github:sinsickworks/raven-mcp`)는 0.1.0으로만 확인했다. 0.1.1은 이 기계의 git 저장소에서 설치해(`npm install git+file://...`) 확인했다. `raven --version`이 0.1.1이었고 `import`가 되었다.
- **Windows의 파일 잠금:** 다른 프로그램이 상태 파일을 1초 넘게 잡고 있는 경우. 그때는 저장이 실패하고 오류가 보고된다. 단위 테스트로만 확인했다.
- **운영:** 며칠 이상의 장기 실행.

## 0.1.0 (2026-12-17)

### 환경

- **검증 시점:** 2026-12-17(KST)
- **기계와 런타임:** Windows 11 Pro(10.0.26300, x64), Node.js 24.22.2, npm
- **의존성:** node-datachannel 0.33.7(libdatachannel), MCP SDK 2.5.0(server·client), zod 4.6.7
- **방식:**
  - 기계 한 대에서 노드를 별도 프로세스와 별도 폴더로 띄웠다.
  - 연결은 실제 WebRTC로 맺었다. 호스트 후보만 썼고 STUN은 쓰지 않았다.
  - 릴레이는 이 기계의 루프백(127.0.0.1)에서 띄웠다.
  - 에이전트는 공식 MCP SDK 클라이언트(stdio)로 대신했다.
  - 외부와는 통신하지 않았고, 본문은 모두 합성 데이터다.

### 결과

| 묶음 | 명령 | 결과 | 시간 |
| --- | --- | --- | --- |
| 단위 | `npm test` | 30/30 통과 | 2.7초 |
| 종단 간 | `npm run test:e2e` | 23/23 통과 | 57초 |
| 데모 | `npm run demo` | PASS · 0 fail · 3 pass | 약 7초 |
| 반복 | `node scripts/repeat.js 20` | 20회 모두 기대대로, 편차 0 | 회당 6.3~7.3초(중앙값 6.9초) |

당시 반복 실행의 회차별 표와 원자료(`evidence/repeat.md`, `evidence/repeat.json`)는 0.1.1의 반복 실행으로 바꾸었다. 0.1.0 때의 것은 git 기록에 있다.

#### 종단 간 테스트가 확인한 것

**짝짓기**
- CLI 코드 두 개로 짝이 지어진다. 코드는 약 1KB다. 양쪽 안전 번호가 같다.
- 이미 짝인 상대의 초대와 손상된 코드는 거부한다.

**설계 문서의 장면**
- `busan` 에이전트의 세션 2가 받은편지함을 읽지 않고 확인 지점을 찍는다.
- 그러면 `seoul#2`가 다음과 같이 판정된다.
  - 판정: `fail / unread-at-checkpoint`
  - 원인: `session-not-reading`(세션 1은 읽음, 세션 2는 읽지 않음)
  - 전송 손실은 아니라고 명시한다(도착 영수증이 있음).
- CLI(종료 코드 1)와 MCP 결과가 같다.

**수정 후와 대조군**
- 세션 시작 때 받은편지함부터 읽게 고치면 같은 변경이 `pass`로 바뀐다. 이전 확인 지점은 메모로 남는다.
- 매 세션 받은편지함부터 읽는 에이전트는 세션을 세 번 다시 시작해도 실패가 없다.

**그 밖의 판정**

| 경우 | 판정 |
| --- | --- |
| 두 번 반영 | `fail` |
| 읽고 처리하지 않은 채 확인 지점 | `fail` |
| 이유를 적고 건너뜀 | `pass` |
| 답장의 `refs` | 보낸 쪽에 "누가 답했는지"로 연결됨 |

**상대가 꺼짐**
- 판정은 `pending / queued`(종료 코드 2)이고, 실패 표시가 없다.
- 코드로 재연결하면 곧바로 전송되고 반영된다.

**영수증 유실**
- 실험용 플래그로 받는 노드의 영수증을 막았다.
- 그동안은 `pending / awaiting-arrival`이다. 전송 손실이라고 단정하지 않는다.
- 노드를 재시작하면 변경을 다시 보내고 중복은 건너뛴다. 결과는 도착 1, 중복 1, 에이전트에게 건넨 것 1, 반영 1이다.

**노드 재시작**
- 열려 있던 에이전트 세션이 끝나고, 읽고 처리하지 않은 변경이 읽지 않음으로 돌아간다. 보낸 쪽은 `returned`를 본다.
- MCP 어댑터는 새 세션으로 다시 붙고 에이전트에게 알린다.

**릴레이**
- 한쪽만 재시작하든 양쪽이 동시에 재시작하든, 코드 없이 다시 연결된다.
- 릴레이가 받은 것은 노드 ID 앞으로 봉인된 덩어리뿐이다. 그 안에서 SDP, 후보, 지문, 라벨, 본문이 보이지 않았다.
- 우편함에 넣은 가짜 덩어리 세 종류는 세기만 하고 증거 기록에 남기지 않았다.

**MCP**
- 2025 초기화와 2026-07-28 협상 모두에서 도구 9개가 그대로 보인다.
- 모든 입력은 엄격 스키마이고, 문자열에는 모두 패턴이나 길이 제한이 있다. URL, 경로, 호스트, 명령, 코드, 키를 받는 매개변수가 없다.
- 다음 입력은 노드에 닿기 전에 거부된다: 모르는 상대, URL, 경로 모양 ID, 추가 인자, 8000자 초과 본문, 범위 밖 숫자.
- 에이전트 연결로는 짝짓기, 재연결, 정지를 할 수 없다.
- 노드가 꺼져 있으면 경로 없이 "not running"이라고 알린다.

**개인정보**
- 합성 이메일, 토큰, IP, 문구를 본문에 넣었다.
- 그 값은 받는 에이전트의 받은편지함과 두 노드의 `changes.jsonl`에만 있었다.
- 다음 어디에서도 이 값과 주소·SDP·후보·키·코드가 나오지 않았다.
  - MCP 결과 20여 개
  - CLI 출력 16개
  - 증거 기록과 상태 파일
  - 노드 로그
- 노드 폴더의 어떤 파일에도 코드와 SDP가 저장되지 않았다.

**세 노드**
- 한 노드가 두 상대와 짝을 지어도 링크와 판정은 상대별로 따로 간다.
- 한 상대는 다른 상대가 보낸 변경 ID를 알 수 없다.

**예제**
- `examples/delivery-gate.js`는 판정을 종료 코드로 돌려준다(대기 2, 정상 0).
- `examples/scripted-agent.js`는 반영과 건너뜀을 기록한다.

#### 개발 중에 잡은 결함

- **"두 번 반영" 오판:** 재연결 때 다시 보낸 "반영" 영수증이 실시간 영수증과 시각이 1ms 달라 중복 제거를 통과했다. 그래서 데모가 한 번만 반영한 변경을 "두 번 반영"으로 판정했다. 영수증마다 받는 쪽 증거 기록의 일련번호(`ref`)를 달아 정확히 거르도록 고쳤다.
- **프로세스 종료 지연:** 릴레이 폴링의 35초 타이머가 해제되지 않아 프로세스 종료가 늦어졌다. 고쳤다.

### 검증하지 않은 범위(0.1.0)

- **실제 네트워크:**
  - 서로 다른 두 기계 사이
  - 실제 NAT와 STUN 서버 경유. 외부 통신을 하지 않는다는 조건 때문에 실행하지 않았다.
  - TURN. 이 버전은 지원하지 않는다.
- **실제 에이전트:** 실제 LLM 에이전트 클라이언트에 MCP로 붙이는 것. 공식 SDK 클라이언트로만 확인했다.
- **다른 실행 환경:**
  - macOS와 Linux. 유닉스 소켓 경로와, 비정상 종료 뒤 소켓 파일을 정리하는 동작은 실행해 보지 않았다.
  - Node 22. `engines`는 22 이상이지만 24에서만 돌렸다.
- **사람이 하는 조작:**
  - 터미널에서 코드를 직접 붙여 넣는 대화형 입력. 테스트는 표준 입력 파이프로만 했다.
  - Windows 방화벽 허용 창.
- **운영:**
  - `raven relay`를 https 리버스 프록시 뒤에서 운영하는 것
  - 며칠 이상의 장기 실행과 증거 기록 크기
  - 짝이 많은 경우
  - 8000자에 가까운 다국어 본문
- **배포:** npm 배포 뒤 `npx`로 설치하는 경로. 배포하지 않았다.

## 아직 정하지 않은 것

2026-12-18(0.1.2) 기준이다.

- **라이선스:** 저장소는 소유자가 GitHub에 `sinsickworks/raven-mcp`로, MIT 라이선스로 공개했다. 저작권자는 "신식수공업 (sinsickworks)"로 적혀 있다. 의존성 node-datachannel은 MPL-2.0이다.
- **npm 배포:** 정해졌다. 패키지 이름은 `@sinsickworks/raven`이고, 0.1.2가 2026-12-18에 배포됐다(위 0.1.2의 "npm 배포와 설치 확인").
- **릴레이:** 지금은 각자 띄운다. 공개 릴레이를 둘지는 정하지 않았다.
- **STUN 기본값:** 지금은 없다. 다른 네트워크 사이라면 사람이 지정해야 한다.
- **TURN 지원:** 할지 말지.
