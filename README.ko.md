# 파세오 오피스

**파세오에서 엑셀·PDF 등 오피스 파일, STP(STEP)·CAD 뷰어, 파세오 리모트(TailRemote를 쓰는 원격 제어)까지 세련된 One UI 감각의 모바일 UI/UX로 경험해 보세요.**

파세오 오피스는 Windows PC의 업무 환경을 휴대폰 안으로 자연스럽게 옮겨 줍니다. 한 손으로도 편하게 다루는 모바일 화면에서 엑셀 통합 문서를 편집하고, 3D STEP 모델과 CAD 도면을 확인하며, Windchill PLM 품목 조회부터 메일 답장과 Git 커밋 검토까지 이어 갈 수 있습니다. PC 화면을 직접 조작해야 할 때는 VPN 직접 연결과 파세오 릴레이를 모두 지원하는 파세오 리모트로 바로 접속해 보세요.

[English](README.md)

## 한 손에 맞춘 세련된 모바일 UI/UX

One UI 감각의 모바일 UI/UX를 바탕으로 보는 영역은 화면 위쪽에, 조작하는 영역은 아래쪽에 배치했습니다. 휴대폰으로 긴 문서와 목록을 다룰 때 손이 덜 피로하도록 설계했습니다.

- **콘텐츠에 집중하는 화면:** 스크롤을 내리면 상단 바와 도구 막대가 자연스럽게 숨겨지고, 필요할 때 다시 나타납니다.
- **아래쪽에 모인 조작계:** 주요 버튼은 하단 막대에 두고, 세부 선택 메뉴는 화면 아래에서 시트로 올라와 한 손으로 누르기 편합니다.
- **익숙한 모바일 제스처:** 항목을 길게 눌러 선택하고 드래그로 여러 개를 한꺼번에 고를 수 있으며, 뒤로 가기 제스처로 한 단계씩 이전 화면으로 돌아갑니다.
- **데스크톱 앱까지 일관된 경험:** 같은 패널이 PC 데스크톱 앱에서는 키보드 단축키와 촘촘한 배치에 맞춰 동작합니다.

## 엑셀, 파워포인트, 워드, PDF

![휴대폰과 PC 화면에서 연 엑셀 통합 문서와 파일 목록](media/ko/excel.png)

큰 엑셀 통합 문서도 모바일 화면에서 부드럽게 둘러보고 셀을 눌러 값이나 수식을 바로 고칠 수 있습니다. 정렬, 필터, 서식 같은 편집 도구도 터치로 다루기 쉽게 정리했습니다. 저장할 때는 PC에 설치된 Excel이 직접 파일을 기록하므로, 모바일 화면에 표시되지 않는 요소도 손상 없이 유지됩니다. 파워포인트, 워드, PDF 파일도 PC에서 보는 그대로 페이지 단위로 열립니다.

## CAD 도면과 STEP 3D 뷰어

![휴대폰과 PC 화면에서 연 플랜지 DXF 도면](media/ko/drawing.png)

휴대폰에 별도 CAD 프로그램을 설치하지 않아도 DWG와 DXF 도면을 앱 안에서 바로 열어 볼 수 있습니다. 두 손가락으로 확대·축소하고, 레이어를 켜고 끄며, 선과 선 또는 두 점 사이의 거리를 잴 수 있습니다. STP(STEP) 3D 모델은 자유롭게 회전하고 단면으로 잘라 보거나 분해해서 살펴볼 수 있으며, 부품을 누르면 이름과 크기를 확인하거나 해당 부품만 따로 띄워 볼 수 있습니다.

## Windchill PLM

![휴대폰에서 본 Windchill 기어 부품과 첨부 도면, PC에서 본 품목 목록](media/ko/plm.png)

품번, 품명, 프로젝트로 원하는 부품을 빠르게 찾고, 여러 품번을 한꺼번에 붙여 넣어 조회할 수 있습니다. BOM 구조를 따라 내려가며 리비전과 상태를 확인하고, 연결된 3D 모델과 도면 파일을 그 자리에서 바로 엽니다. 필요한 도면은 한꺼번에 내려받거나 메일에 첨부할 수 있으며, 플러그인은 Windchill 데이터를 읽기만 하므로 서버의 정보는 변경하지 않습니다.

## 파세오 리모트: VPN과 릴레이 두 방식의 원격 제어

![휴대폰 세로 화면과 가로 화면에서 조작하는 Windows PC 원격 데스크톱](media/ko/remote.png)

PC 프로그램을 직접 다뤄야 할 때는 TailRemote를 쓰는 원격 제어 기능인 파세오 리모트로 Windows PC 화면을 휴대폰에서 바로 조작해 보세요. 소리 출력은 물론 터치와 트랙패드 전환, 키보드, 클립보드 공유, 파일 전송까지 지원합니다.

- **직접 연결:** 로컬 네트워크나 Tailscale 같은 VPN으로 연결해 지연을 최소화합니다.
- **릴레이 연결:** 휴대폰이 PC에 직접 접속할 수 없는 환경에서는 파세오가 맺어 둔 연결을 통해 접속하므로 포트를 열거나 VPN을 따로 설정할 필요가 없습니다.

가능한 경로로 먼저 연결한 뒤 세션 중에도 직접 연결 경로를 계속 탐색해 자동으로 전환합니다.

## 파일 탐색과 Git

![휴대폰과 PC 화면에서 본 프로젝트 폴더와 파일 목록](media/ko/files.png)

연결된 모든 Windows PC의 드라이브를 검색하고, 파일을 복사·이동·압축·삭제할 수 있습니다. 파일 작업은 되돌릴 수 있으며, 사진과 동영상은 앱 안에서 바로 미리 보고 어떤 파일이든 AI 대화에 첨부할 수 있습니다. Git 저장소에서는 변경 사항을 줄 단위로 검토하고 커밋, 푸시, 이력 조회까지 처리합니다.

## Outlook 메일

![휴대폰 받은 편지함과 PC에서 연 첨부 파일이 있는 Outlook 메일](media/ko/mail.png)

PC에 설치된 Outlook의 메일을 모바일에서 읽고, 검색하고, 답장하고, 폴더별로 정리합니다. 첨부 파일도 파세오 오피스의 뷰어로 바로 열리므로, 메일로 받은 문서나 도면을 한 번의 터치로 확인할 수 있습니다.

## 하드웨어 모니터

![휴대폰 하단 시트와 PC 사이드바 옆에 열린 하드웨어 모니터 그래프와 드라이브 용량](media/ko/monitor.png)

사이드바 아래에서 연결된 PC마다 CPU, RAM, GPU, VRAM, 디스크 사용률을 바로 확인할 수 있으며, 사용률이 80%를 넘으면 색이 바뀌어 눈에 띕니다. 항목을 누르면 휴대폰에서는 아래에서 시트로 올라오는 상세 화면이 열려 최근 10분 그래프, NVIDIA GPU 온도와 전력, 네트워크 속도, 드라이브별 남은 용량을 보여 줍니다. CPU와 메모리를 가장 많이 쓰는 프로그램 이름도 항목 옆에 함께 표시되며, PC마다 접어 두거나 숨길 수 있습니다.

*위 화면은 플러그인의 실제 인터페이스에 지어낸 예시 자료를 넣어 구성한 것입니다.*

## 언어

인터페이스는 파세오 앱의 언어를 따르며, 따로 고르지 않으면 시스템 언어를 따라갑니다. 한국어와 영어가 기본 포함되며, 그 외 언어에서는 영어로 표시합니다.

## 설치

Paseo 0.22.4 이상, Node.js 22 이상, npm, Git이 설치된 Windows PC가 필요합니다.

```sh
paseo plugin add https://github.com/Asuka22687/paseo-office-mobile
```

쓰려는 기능에 따라 PC에 필요한 프로그램이 다릅니다.

- **Office 파일:** Excel, PowerPoint, Word. `.xlsx` 파일은 Excel 없이도 열 수 있으며, 저장할 때는 Excel을 사용합니다.
- **메일:** 클래식 Outlook.
- **STEP 모델:** FreeCAD.
- **Windchill:** Python 3.

메일, Windchill, 원격 제어는 기본으로 꺼져 있습니다. 플러그인 설정에서 PC마다 개별적으로 켤 수 있습니다.

### Windchill

PC의 `%LOCALAPPDATA%\paseo-office\settings\windchill.env` 파일에 서버 주소와 조회할 제품 ID를 적습니다.

```dotenv
WINDCHILL_URL=https://plm.example.org/Windchill
WINDCHILL_PRODUCT=OR:wt.pdmlink.PDMLinkProduct:12345
```

그런 다음 플러그인 설정에서 Windchill을 켜고 계정을 입력합니다. 플러그인은 Windchill의 OData 서비스(`ProdMgmt`, `CADDocumentMgmt`, `DataAdmin`)로 읽기만 수행하며, 품목 목록 사본을 PC에 저장해 둡니다.

속성 이름은 사이트마다 다를 수 있습니다. 기본값과 다른 항목만 지정하고, 사용하지 않을 항목은 비워 둡니다.

| 설정 | 기본값 | 설명 |
| --- | --- | --- |
| `WINDCHILL_FIELD_DESCRIPTION` | `DESCRIPTION` | 품목이나 도면 설명 |
| `WINDCHILL_FIELD_VENDOR` | `VENDOR` | 제조사 |
| `WINDCHILL_FIELD_PARTNUMBER` | `PARTNUMBER` | 보조 품번 |
| `WINDCHILL_FIELD_DESIGNER` | `DESIGNER` | 설계자 |
| `WINDCHILL_FIELD_MATERIAL` | `MATERIAL` | 재질 |
| `WINDCHILL_FIELD_FINISH` | `FINISH` | 표면 처리 |
| `WINDCHILL_FIELD_CUSTOMER` | 없음 | 프로젝트 폴더 고객사 |
| `WINDCHILL_FIELD_PROJECT` | 없음 | 프로젝트 폴더 프로젝트명 |
| `WINDCHILL_FIELD_PROPOSED` | 없음 | 프로젝트 폴더 제안일 |

요청할 때마다 계정을 함께 보내므로 주소는 `https://`로 시작해야 합니다. HTTPS를 쓰지 않는 사내망 서버라면 `WINDCHILL_ALLOW_HTTP=1`을 추가합니다.

## 접근 범위와 보안

신뢰하는 PC에만 설치하고, 해당 PC를 사용해도 되는 사람에게만 접근 권한을 공유합니다.

- 파일 및 Git 작업은 PC의 파일을 실제로 변경합니다. Outlook은 로그인한 사용자 계정으로 메일을 보냅니다. 원격 제어는 데스크톱 전체를 조작할 수 있습니다.
- Windchill 계정은 파세오를 실행하는 Windows 사용자 계정의 `windchill.env` 파일에 평문으로 저장됩니다.
- 암호나 보안 레이블이 걸린 문서는 로그인한 사용자의 권한으로 PC의 Office에서 엽니다. 플러그인은 보안 레이블을 절대 제거하지 않습니다.
- Windows에 설치하면 원격 제어가 꺼져 있어도 고정 버전의 [TailRemote](https://github.com/LewisOrton/tailremote) 릴리스를 내려받아 해시를 검사합니다. TailRemote는 AGPL-3.0 라이선스의 별도 프로그램입니다.

## 기반 프로젝트

[Paseo Folder Explorer](https://github.com/wangfh5/paseo-folder-explorer)를 기반으로 만들었습니다. MIT 라이선스이며 자세한 내용은 [LICENSE](LICENSE)와 [타사 고지](THIRD_PARTY_NOTICES.md)에서 확인할 수 있습니다.

원격 제어는 공식 [TailRemote](https://github.com/LewisOrton/tailremote) 릴리스를 고치지 않고 별도 프로그램으로 실행합니다(AGPL-3.0). DWG 파일은 [LibreDWG](https://github.com/mlightcad/libredwg-web)(GPL-3.0)로 읽습니다. 둘 다 설치할 때 내려받으며 이 저장소에는 들어 있지 않습니다. 파세오 오피스는 TailRemote, Tailscale, 삼성전자와 제휴한 제품이 아니며, One UI는 삼성전자의 상표입니다.
