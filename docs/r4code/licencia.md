# Licencia de R4Code

R4Code se distribuye bajo **GNU General Public License v3.0** (`GPL-3.0-only`, texto completo en [`LICENSE`](../../LICENSE)) desde 2026-12-15. La decisión permite incorporar código de [vorssaint/vorssaint-utils](https://github.com/vorssaint/vorssaint-utils) (GPL-3.0) en el notch nativo.

## Origen y aviso MIT de t3code

R4Code es un fork de [pingdotgg/t3code](https://github.com/pingdotgg/t3code), publicado por T3 Tools Inc. bajo licencia MIT. La MIT permite distribuir el trabajo derivado bajo otra licencia, pero exige conservar el aviso de copyright y el permiso en todas las copias o porciones sustanciales del código original. Ese texto vive, sin cambios, en [`LICENSES/MIT-t3code.txt`](../../LICENSES/MIT-t3code.txt).

- El código heredado de t3code sigue disponible bajo MIT en su origen. En este repositorio, el conjunto se distribuye bajo GPL-3.0.
- `LICENSES/MIT-t3code.txt` está declarado en [`third-party-licenses.config.json`](../../third-party-licenses.config.json), así que viaja en los avisos de terceros de desktop, web y `apps/mobile`. La app Nitro (`apps/mobile-nitro`) tiene su lista escrita a mano en `src/features/settings/licenses.ts` y trae su propia entrada.
- Las licencias de dependencias y assets de terceros no cambian: cada uno conserva la suya.
- La licencia cubre solo el código. El nombre, wordmark, íconos y marca de T3 siguen las reglas de [TRADEMARK.md](../../TRADEMARK.md).

## Metadatos

El identificador SPDX es `GPL-3.0-only` en `apps/server/package.json` (el único paquete publicable), en el `package.json` que genera el build de desktop y en el `metainfo.xml` de Linux de R4Code. La atribución del About de desktop (`packages/shared/src/distribution.ts`) dice `GPL-3.0 License`. Los paquetes del workspace son `private` y no declaran licencia. Los paquetes de `packaging/aur/` empaquetan t3code upstream y mantienen `MIT`. El sitio `apps/marketing` describe T3 Code upstream (no R4Code) y también sigue diciendo MIT.

## Licencia de vorssaint-utils (verificada)

Verificado el 2026-12-15 sobre `vorssaint/vorssaint-utils`, commit `72f0b57494a87af5ddb699ee44ff2af1a16697eb` (rama `main`):

- `LICENSE` es el texto de GNU GPL versión 3.
- Los 1057 archivos `.swift` de `Sources/` (749) y `Tests/` (308) y los scripts de `Tools/` y `build.sh` llevan `SPDX-License-Identifier: GPL-3.0-or-later` y `Copyright (C) 2026 Vorssaint`. Ningún archivo declara otra cosa.
- `TRADEMARKS.md` confirma "GPL-3.0-or-later" para el código fuente y no concede el nombre, logo, ícono, identidad de bundle ni identidad de firma de Vorssaint.
- Es compatible con R4Code: el código `GPL-3.0-or-later` se puede usar bajo GPL-3.0 y combinar con `GPL-3.0-only`. El conjunto que distribuye R4Code queda bajo GPL-3.0-only. Cada archivo copiado conserva su propio encabezado `GPL-3.0-or-later`, sin cambiarlo.
- Excepciones dentro de ese repositorio que no son GPL y no se pueden reetiquetar: `Sources/RecorderGIFCodec/vendor/cgif` (MIT, Daniel Löbl) y `Resources/FinderNewFileTemplates/LICENSE-MenuWish.txt` (MIT, Goonwb). Si se copian, traen su aviso. `Resources/Brand/` (ícono y logo) cae bajo `TRADEMARKS.md` y no se copia.

## Cómo atribuir código que viene de vorssaint

Todo archivo que copie, porte o derive código de vorssaint-utils conserva su encabezado original tal cual y agrega debajo la línea de adaptación. Para un archivo con el encabezado habitual de vorssaint queda así (adaptá el estilo del comentario al lenguaje):

```
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vorssaint
// Derived from vorssaint-utils (https://github.com/vorssaint/vorssaint-utils) at <commit corto>.
// Adapted for R4Code: <qué se cambió, en una línea>.
```

Reglas:

1. Conservá titular, año y SPDX del archivo original literalmente. Si el archivo trae otro encabezado, mantenelo y agregá las dos líneas de abajo.
2. Si un archivo mezcla código de vorssaint con código propio, el encabezado va igual y aclara qué partes derivan. Las líneas propias nuevas siguen la licencia del repositorio (`GPL-3.0-only`).
3. La GPL-3.0 (sección 5a) exige avisos de modificación visibles: la línea `Adapted for R4Code` y el historial de git cubren ese requisito.
4. Si se copia un directorio entero (por ejemplo `native/<módulo>/`), además lleva un `UPSTREAM.md` con la URL, el commit de origen y los archivos tomados, como ya hace `apps/mobile/modules/t3-source-text/UPSTREAM.md`.
5. Los archivos vendorizados con otra licencia (cgif, MenuWish) traen su `LICENSE` y se declaran en `third-party-licenses.config.json`.
6. Los assets de vorssaint (imágenes, sonidos, fuentes, íconos) se revisan por separado: la licencia del código no implica que el asset tenga la misma, y la marca no se copia.
7. Un binario que incluye código de vorssaint obliga a ofrecer el código fuente correspondiente bajo GPL-3.0. Los releases de este repositorio ya apuntan al código público; no lo muevas a un repositorio privado.
8. Si el upstream cambia de licencia, lo ya copiado conserva la que tenía en el commit de origen; el commit citado en el encabezado lo prueba.
