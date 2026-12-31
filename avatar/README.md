# avatar

デバッグ画面（`http://localhost:8787/`）に表示するノアの 3D モデルを置くフォルダです。

- `noa.vrm`: 表示するモデル。場所は `AVATAR_VRM_PATH` で変えられます。
- `placeholder.vrm`: `noa.vrm` がないときに代わりに表示する仮のモデル。
- ファイルを置き換えると、開いているデバッグ画面が 10 秒以内に読み直します（Bot の再起動は不要）。新しいファイルが読めないときは、表示中のモデルをそのまま使います。
- 中身は Git 管理外です。

## モデルに必要なもの

VRM 0.x / 1.0 のどちらでも読めます。外部ファイルを参照する VRM は読み込みません。

| 用途 | 使うもの | ないとき |
| --- | --- | --- |
| 口 | 表情 `aa`・`ih`・`ou`・`ee`・`oh` | 口が動かない |
| まばたき | 表情 `blinkLeft`・`blinkRight`（なければ `blink`） | まばたきしない |
| 表情 | 表情 `happy`（話している間に少し強める）、`surprised` | 無表情のまま |
| 視線 | ボーン `leftEye`・`rightEye` | 目は動かず、頭だけが動く |
| 頭と体 | ボーン `head`・`neck`・`spine`・`chest` または `upperChest`、左右の `UpperArm`・`LowerArm` | `head` と腕は必須 |
| 髪の揺れ | 頭の下にある `Hair` で始まる名前のスプリングボーン | 髪は揺れない |

VRoid Studio 由来のモデル（`Fcl_MTH_Fun` などのモーフがある顔）では、口を開けずに笑う表情を自動で使います。

## 2D アバター

デバッグ画面の「表示」で 2D を選ぶと、VRM の代わりにイラスト（`web/debug/avatar2d/`）を動かします。こちらは Git 管理下にあり、このフォルダのファイルは使いません。

- `legs.png`: 脚と靴（ショートパンツに隠れる部分も描いてある）。`body.png`: パーカーの胴体とフード、ショートパンツ、首（頭と腕に隠れる部分も描いてある）。`arms.png`: 下ろした袖と手。`armsup.png`: 手を上げた姿の袖と手。`face.png`: 髪のない頭。`hair.png`: 髪とヘアピン。どれも背景は透過で、同じ大きさ（1792×2400）のキャンバスに置いてある。位置は `meta.json` の単位（896×1200）で扱う。
- `blink.png`・`happy.png`: 目の差し替え（まばたき、笑顔）。`nomouth.png`: 元絵の口を肌色で隠すパーツ。口そのものはページが 1 つの形として描き、上唇を固定したまま下あごが下がるように開く（位置は `meta.json` の `mouth`）。
- 作り直すときは、元絵を `original.jpg` として置いたフォルダで `node --env-file=.env scripts/avatar2d/generate_variants.cjs <フォルダ>`（高解像度の `base.jpg` と、頭なし・髪なし・腕なし・脚だけ・手を上げた絵・表情差分を描く。位置がずれた絵は名前を指定して描き直す）、続けて `python3 scripts/avatar2d/build_assets.py <フォルダ> web/debug/avatar2d`（numpy・Pillow・scipy が必要。組み上げた結果が元絵とどれだけ違うかを最後に表示する）。
