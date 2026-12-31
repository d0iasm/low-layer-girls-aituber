# avatar/samples

腕を動かしたときの体とパーカーの形の変わり方を調べるための、見本の VRM です。ノアの見た目の素材には使いません。

| ファイル | 題名 | 作者 | 特徴 |
| --- | --- | --- | --- |
| `8590256991748008892.vrm` | AvatarSample_A | VRoid Project | ゆったりしたカーディガン |
| `6493143135142452442.vrm` | AvatarSample_B | VRoid Project | 袖の太いジャンパーとスカート |
| `8329890252317737768.vrm` | AvatarSample_C | VRoid Project | えりの高いジャケット |
| `9062029997384823765.vrm` | （空欄） | （空欄） | 大きめの赤いパーカー（ノアの服に一番近い） |

4 つとも VRM 0.x で、アニメーションは入っていません。動きは、ポーズを与えて調べます。2D アバターと同じ腕の動きをさせて並べるには、`scripts/avatar2d/compare/compare.mjs` を使います。

## 見本から分かったこと

- 腕を動かしても、袖は筒の太さを保つ。腕が手前を向くと筒は短く見えるが、細くはならない。袖口の帯と手も、つぶれずに見える。
- 身振りで手が出るのは、体の前か肩の横。上腕は体の横から少し離れて前に出て、ひじは直角ほど曲がる。下ろした上腕から前腕だけが真横に出る姿勢は不自然に見える。
- ひじを深く曲げると、前腕の袖が上腕の袖の上に重なり、ひじの外側は袖の幅で丸くなる。
- 腕を下ろすと、袖の上の端は肩の傾きに沿う。腕を水平より上げると、肩が持ち上がる。胴の布と裾は、腕の動きではほとんど動かない。

## 利用条件

4 つとも、ファイルに埋め込まれた利用条件は同じ VRoid Hub の条件です（`otherLicenseUrl`）。

- 使える人: 全員（`allowed_to_use_user=everyone`）
- 改変: 可（`modification=allow`）
- 再配布: 可（`redistribution=allow`）
- クレジット表記: 不要（`credit=unnecessary`）
- 商用利用: 可（個人は営利まで、法人も可）

<https://hub.vroid.com/license?allowed_to_use_user=everyone&characterization_allowed_user=everyone&corporate_commercial_use=allow&credit=unnecessary&modification=allow&personal_commercial_use=profit&redistribution=allow&sexual_expression=allow&version=1&violent_expression=allow>
