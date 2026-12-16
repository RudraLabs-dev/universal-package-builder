# -*- mode: python ; coding: utf-8 -*-
# A PyInstaller spec: also a .spec file, but not an RPM spec.
a = Analysis(['app.py'], pathex=[], binaries=[], datas=[])
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, name='app', console=True)
