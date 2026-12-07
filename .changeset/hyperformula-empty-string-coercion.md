---
"effect-formula": patch
---

In `compatibility: "hyperformula"` mode, coerce empty text `""` to `0` in numeric conversions (`SUM`, `PRODUCT`, arithmetic) and to `FALSE` in boolean conversions (`NOT`, `IF`, `AND`, `OR`, `XOR`, `IFS`), while preserving empty text as `Text` (not `Blank`) and keeping default OpenFormula mode strict.
