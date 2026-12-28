# Third-party notices

```text
kit/files/icons.ts contains SVG icons from Material Icon Theme
(https://github.com/material-extensions/vscode-material-icon-theme), with their
colors toned as Paseo tones them.

  MIT License
  Copyright (c) 2025 Material Extensions

  Permission is hereby granted, free of charge, to any person obtaining a copy
  of this software and associated documentation files (the "Software"), to deal
  in the Software without restriction, including without limitation the rights
  to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  copies of the Software, and to permit persons to whom the Software is
  furnished to do so, subject to the following conditions:

  The above copyright notice and this permission notice shall be included in
  all copies or substantial portions of the Software.

  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  SOFTWARE.

icon.png is drawn after the "monitor-smartphone" icon from Lucide (https://lucide.dev),
Copyright (c) Lucide Contributors, licensed under the ISC License
(https://github.com/lucide-icons/lucide/blob/main/LICENSE).

The icon toning, the Remote-SSH link format in kit/files/open-target.ts, and the
style values in kit/design/native.ts follow Paseo (https://github.com/getpaseo/paseo),
Copyright (c) 2025-present Mohamed Boudra, licensed under the Apache License,
Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0).

--------------------------------------------------------------------------------
Programs and libraries that this repository does not contain

They are downloaded when the plugin is installed, each from its own publisher and
under its own license. The MIT license above does not cover them.

TailRemote (https://github.com/LewisOrton/tailremote), Copyright (c) its authors,
licensed under the GNU Affero General Public License, Version 3.0.
  Remote control runs the official signed Windows release, unmodified, as a
  separate program, and talks to it over its HTTP API and WebRTC. Its LICENSE and
  THIRD_PARTY_LICENSES.md are kept beside it in features/remote/workers/tail. The
  source of the pinned version, which features/remote/workers/tail.json names, is
  at https://github.com/LewisOrton/tailremote/releases. None of its source code
  is in this repository. Comments that begin with "TailRemote:" name the places
  that a value or a message of its interface has to agree with.
  Paseo Office is not affiliated with or endorsed by TailRemote or Tailscale Inc.

@mlightcad/libredwg-web (https://github.com/mlightcad/libredwg-web), a build of
GNU LibreDWG, licensed under the GNU General Public License, Version 3.0.
  Only the DWG converter (features/cad/workers/dwg.cjs) loads it, in a process of
  its own. Whoever passes on the converter together with this library has to do so
  under the terms of the GPL. The MIT license of the converter allows that.

The other packages in package-lock.json are under the MIT, ISC, BSD-3-Clause,
Zlib and MPL-2.0 licenses. The license of each is in its folder in node_modules.
```
