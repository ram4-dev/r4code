# Licencia de R4Code

R4Code se distribuye bajo **GNU General Public License v3.0** (`GPL-3.0-only`, texto completo en [`LICENSE`](../../LICENSE)) desde 2026-12-15. La decisión permite incorporar código de [vorssaint/vorssaint-utils](https://github.com/vorssaint/vorssaint-utils) (GPL-3.0) en el notch nativo.

## Origen y aviso MIT de t3code

R4Code es un fork de [pingdotgg/t3code](https://github.com/pingdotgg/t3code), publicado por T3 Tools Inc. bajo licencia MIT. La MIT permite distribuir el trabajo derivado bajo otra licencia, pero exige conservar el aviso de copyright y el permiso en todas las copias o porciones sustanciales del código original. Ese texto vive, sin cambios, en [`LICENSES/MIT-t3code.txt`](../../LICENSES/MIT-t3code.txt).

- El código heredado de t3code sigue disponible bajo MIT en su origen. En este repositorio, el conjunto se distribuye bajo GPL-3.0.
- `LICENSES/MIT-t3code.txt` está declarado en [`third-party-licenses.config.json`](../../third-party-licenses.config.json), así que viaja en los avisos de terceros de desktop, web y mobile.
- Las licencias de dependencias y assets de terceros no cambian: cada uno conserva la suya.
- La licencia cubre solo el código. El nombre, wordmark, íconos y marca de T3 siguen las reglas de [TRADEMARK.md](../../TRADEMARK.md).

## Metadatos

El identificador SPDX es `GPL-3.0-only` en `apps/server/package.json` (el único paquete publicable), en el `package.json` que genera el build de desktop y en el `metainfo.xml` de Linux de R4Code. La atribución del About de desktop (`packages/shared/src/distribution.ts`) dice `GPL-3.0 License`. Los paquetes del workspace son `private` y no declaran licencia. Los paquetes de `packaging/aur/` empaquetan t3code upstream y mantienen `MIT`.

## Cómo atribuir código que viene de vorssaint

Todo archivo que copie, porte o derive código de vorssaint-utils lleva este encabezado al inicio, antes de los imports (en Swift, Kotlin, TypeScript y Rust; adaptá el estilo del comentario al lenguaje):

```
// Portions derived from vorssaint-utils (https://github.com/vorssaint/vorssaint-utils)
// Copyright (c) <año(s)> <titular(es), tal cual figuran en el repositorio original>
// SPDX-License-Identifier: GPL-3.0-only
// Adapted for R4Code: <qué se cambió, en una línea>.
```

Reglas:

1. Tomá el titular y el año del archivo original (o del `LICENSE` o `README` de vorssaint-utils si el archivo no los trae) y conservalos literalmente. Si el archivo original ya tiene un encabezado, mantenelo y agregá debajo la línea `Adapted for R4Code`.
2. Si un archivo mezcla código de vorssaint con código propio, el encabezado va igual y aclara qué partes derivan. No hace falta partir el archivo.
3. La GPL-3.0 (sección 5a) exige avisos de modificación visibles: la línea `Adapted for R4Code` y el historial de git cubren ese requisito.
4. Si se copia un directorio entero (por ejemplo `native/<módulo>/`), además lleva un `UPSTREAM.md` con la URL, el commit de origen y los archivos tomados, como ya hace `apps/mobile/modules/t3-source-text/UPSTREAM.md`.
5. Verificá la licencia exacta de vorssaint-utils en su `LICENSE` antes de copiar. Si dice `GPL-3.0-or-later`, el encabezado de ese archivo puede decirlo; si es solo GPL-3.0, el encabezado de arriba aplica tal cual. Cualquier otra licencia (GPL-2.0-only, AGPL, propietaria) es incompatible y no se incorpora sin una decisión explícita.
6. Los assets de vorssaint (imágenes, sonidos, fuentes) se revisan por separado: la licencia del código no implica que el asset tenga la misma.
7. Un binario que incluye código de vorssaint obliga a ofrecer el código fuente correspondiente bajo GPL-3.0. Los releases de este repositorio ya apuntan al código público; no lo muevas a un repositorio privado.
