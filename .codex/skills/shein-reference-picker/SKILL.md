---
name: shein-reference-picker
description: Use a garment product image to find and compare SHEIN model-photo references, present three product groups for selection, then save three or four distinct main images from the chosen product into the fashion workbench.
---

# SHEIN Reference Picker

Use this workflow when the user wants SHEIN pose or model references for an apparel product in the AI fashion workbench.

## Assign reference roles

- Treat the workbench product image as **garment truth** for category, silhouette, length, sleeve type, fit, color family, pattern and major construction.
- Treat SHEIN images as **pose and market-style references**. They must not override garment design facts during later generation.

## Find candidates

1. Read the current project image and identify the clothing category before searching. Search tops with tops, pants with pants, skirts with skirts, dresses with dresses, and sets with sets.
2. Prefer products whose visible garment type, fit and length are close to the source. Use sales as a secondary ranking signal after category compatibility.
3. When the user requests Latin-market styling, prefer visible styling cues such as dark hair, warm color grading, Latin urban or resort composition and confident commercial poses. Describe this as a visual direction and never assert a model's real ethnicity from appearance.
4. Exclude obvious category mismatches, mannequins, flat lays, size charts, collages, detail-only images and products without enough model views.
5. Present exactly three distinct product groups with a preview, title, displayed sales and source link. Wait for the user's selection before downloading a group.

## Save the selected group

1. Download three or four model main images from the selected SHEIN product.
2. Prefer clearly different views or poses: front, side or back, walking or weight shift, and sitting when useful for the garment category.
3. Keep the images from the same product group. Do not mix garments from different candidates into one pose set.
4. Save three production references to the current workbench project. Keep a fourth only as an optional visual reference.
5. Offer explicit actions to add the saved set to the reusable pose-reference library and the visual-reference library. Preserve the SHEIN product URL, title, displayed sales, search time and pose descriptions.

If a site verification challenge appears, stop and ask the user to complete it in the visible browser window; resume after the challenge clears.
