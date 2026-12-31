# avatar

デバッグ画面（`http://localhost:8787/`）に表示するノアの 3D モデルを置くフォルダです。

- `noa.vrm`: 表示するモデル。場所は `AVATAR_VRM_PATH` で変えられます。
- `placeholder.vrm`: `noa.vrm` がないときに代わりに表示する仮のモデル。
- ファイルを置き換えると、開いているデバッグ画面が 10 秒以内に読み直します（Bot の再起動は不要）。新しいファイルが読めないときは、表示中のモデルをそのまま使います。
- `noa.vrm` は `python3 scripts/make_noa_vrm.py avatar/noa.vrm` で作れます（numpy・Pillow が必要）。ファイルに埋め込まれた利用条件は、再配布と改変を認めていません。
- `placeholder.vrm` は pixiv Inc. の `VRM1_Constraint_Twist_Sample`（再配布・改変可、クレジット表記不要）です。
- `2d-src/`: 2D アバターの元画像。`tpose/` が今のパーツの元（4K の絵と、描かせるときの指示文 `p_*.txt`）、直下は T ポーズにする前の版です。`design/` はデザインを決めたときの、3 人を並べた案 A〜C です（ノアは案 A に決定）。
- `samples/`: 腕と服の動きを調べるための見本の VRM（`samples/README.md` を参照）。
- 上に挙げたもの以外（演出の状態 `state.json` など）は Git 管理外です。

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

- `legs.png`: 脚と靴（ショートパンツに隠れる部分も描いてある）。`body.png`: 袖のないパーカーの胴体とフード、ショートパンツ、首（頭と腕に隠れる部分も描いてある）。`armr.png`・`arml.png`: ノア自身の右腕と左腕（T ポーズで横に伸ばした袖と手。肩の付け根は胴体に重なるようにぼかしてある）。`armrd.png`・`armld.png`: 同じ腕を下ろした絵（腕を下ろして立っている絵から切り出す。通常時はこちらを表示し、腕が上がる途中で、長さ・幅・肩の位置をそろえながら伸ばした絵に入れ替わる）。`face.png`: 髪のない頭。`hair.png`: 髪とヘアピン。どれも背景は透過で、パーツごとに自分の範囲だけを切り出した画像。置く位置と関節の位置は `meta.json` に 1024×1024 の単位で書いてあり、画像はその 4 倍の画素を持つ。
- `blink.png`・`happy.png`: 目の差し替え（まばたき、笑顔）。`nomouth.png`: 元絵の口を肌色で隠すパーツ。口そのものはページが 1 つの形として描き、上唇を固定したまま下あごが下がるように開く（位置は `meta.json` の `mouth`）。
- 作り直すときは、T ポーズの正面の絵を `original.jpg` として置いたフォルダで `node --env-file=.env scripts/avatar2d/generate_variants.cjs <フォルダ>`（4K の `base.jpg` と、頭なし・髪なし・腕なし・脚だけ・腕を下ろした立ち姿・表情差分を描く。位置がずれた絵は名前を指定して描き直す）、続けて `python3 scripts/avatar2d/build_assets.py <フォルダ> web/debug/avatar2d`（numpy・Pillow・scipy が必要。輪郭に混ざった背景の色と、髪のすき間に残った背景は自動で取り除く。組み上げた結果が元絵とどれだけ違うかを最後に表示する）。
