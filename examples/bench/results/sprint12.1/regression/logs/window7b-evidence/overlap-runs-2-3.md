# Window 7b: runs 2 and 3 of 20 against the other 18, per target

Written by `overlap-runs-2-3.py` from `phase0-4g.json` (raw values). The video pipeline ran
16:43:04-16:55:25 server time, during runs 2 and 3 of 20. Median: the bench's nearest-rank p50.
"Order": the target's place in a run (every run measures the 86 targets in this order). The series
log has no timestamps, so which measurements fell inside the interval is read from the values, not
from a clock. Descriptive only: no verdict is taken from it.

## Counts

- cold fvp, run 2: 72 of 86 targets more than 3 % above the p50 of the other 18, 0 more than 3 % below, 66 outside the range of the other 18 (largest +117.8 %, smallest -1.6 %).
- cold fvp, run 3: 16 of 86 targets more than 3 % above the p50 of the other 18, 4 more than 3 % below, 14 outside the range of the other 18 (largest +21.8 %, smallest -6.0 %).
- cold fvp, run 2, targets 1 to 10 in the run's order (10): against the p50 of the other 18: median +0.4 %, from -1.6 % to +7.9 %, 2 more than 3 % above.
- cold fvp, run 2, targets 11 to 86 in the run's order (76): against the p50 of the other 18: median +12.9 %, from -0.8 % to +117.8 %, 70 more than 3 % above.
- cold fvp, run 3, targets 1 to 3 in the run's order (3): against the p50 of the other 18: median +17.7 %, from +2.4 % to +21.8 %, 2 more than 3 % above.
- cold fvp, run 3, targets 4 to 86 in the run's order (83): against the p50 of the other 18: median +0.8 %, from -6.0 % to +18.8 %, 14 more than 3 % above.
- cold fvp: the p50 of all 20 differs from the p50 of the other 18 in 53 of 86 targets; the five largest: 03-luxel-dom transactions 222.1 vs 219.4 ms (+1.23 %); 03-luxel-dom guide @30ms 284.4 vs 282.2 ms (+0.78 %); 05-htmx-css 203.1 vs 201.6 ms (+0.74 %); 04-vanilla 587.3 vs 584.3 ms (+0.51 %); 03-luxel-dom transactions @30ms 302.2 vs 300.7 ms (+0.50 %).
- cold interactive, run 2: 73 of 86 targets more than 3 % above the p50 of the other 18, 0 more than 3 % below, 75 outside the range of the other 18 (largest +92.1 %, smallest -0.9 %).
- cold interactive, run 3: 12 of 86 targets more than 3 % above the p50 of the other 18, 0 more than 3 % below, 13 outside the range of the other 18 (largest +28.5 %, smallest -2.4 %).
- cold interactive, run 2, targets 1 to 10 in the run's order (10): against the p50 of the other 18: median +0.4 %, from -0.7 % to +4.6 %, 2 more than 3 % above.
- cold interactive, run 2, targets 11 to 86 in the run's order (76): against the p50 of the other 18: median +16.7 %, from -0.9 % to +92.1 %, 71 more than 3 % above.
- cold interactive, run 3, targets 1 to 3 in the run's order (3): against the p50 of the other 18: median +17.0 %, from +7.8 % to +28.5 %, 3 more than 3 % above.
- cold interactive, run 3, targets 4 to 86 in the run's order (83): against the p50 of the other 18: median +0.8 %, from -2.4 % to +22.8 %, 9 more than 3 % above.
- cold interactive: the p50 of all 20 differs from the p50 of the other 18 in 66 of 86 targets; the five largest: 02-react-astro-css transactions @30ms 960.0 vs 937.5 ms (+2.40 %); 04-vanilla @100ms 442.0 vs 439.7 ms (+0.52 %); 01-react-spa transactions @30ms 1357.4 vs 1350.5 ms (+0.51 %); 04-vanilla-css transactions 423.4 vs 421.3 ms (+0.50 %); 02-react-astro-css dashboard @100ms 980.5 vs 976.7 ms (+0.39 %).

## H-BOOT-ARCH targets (cold FVP)

| Order | Target | Run 2 | Run 3 | Range of the other 18 | p50 of all 20 | p50 without runs 2 and 3 |
|---|---|---|---|---|---|---|
| 10 | 03-luxel-dom | 208.1 | 204.4 | 203.4-224.2 | 209.9 | 210.3 |
| 8 | 05-htmx-css | 214.0 | 215.5 | 196.9-220.9 | 203.1 | 201.6 |
| 6 | 02-react-astro-css | 208.7 | 215.4 | 200.9-223.8 | 208.7 | 207.9 |
| 7 | 04-vanilla-css | 566.1 | 588.4 | 565.2-594.6 | 575.2 | 575.2 |

Luxel DOM against the fastest control: x1.033 over all 20 runs (the verdict's figure); x1.043 without runs 2 and 3 (descriptive; the verdict is taken on all 20, as the criterion says).

## Cold FVP (ms)

| Order | Target | Run 2 | Run 3 | p50 of the other 18 | Range of the other 18 | Run 2 vs p50 | Run 3 vs p50 | p50 of all 20 |
|---|---|---|---|---|---|---|---|---|
| 1 | 01-react-spa | 1223.9 | 1434.8 | 1219.0 | 1199.8-1244.1 | +0.4 % | +17.7 % | 1219.0 |
| 2 | 02-react-astro | 394.5 | 374.3 | 365.5 | 350.2-379.2 | +7.9 % | +2.4 % | 365.5 |
| 3 | 04-vanilla | 597.8 | 711.7 | 584.3 | 566.2-601.0 | +2.3 % | +21.8 % | 587.3 |
| 4 | 05-htmx | 365.5 | 370.5 | 365.7 | 356.6-369.4 | -0.1 % | +1.3 % | 365.7 |
| 5 | 05-htmx device-panel | 365.2 | 374.8 | 367.9 | 364.0-380.0 | -0.7 % | +1.9 % | 367.9 |
| 6 | 02-react-astro-css | 208.7 | 215.4 | 207.9 | 200.9-223.8 | +0.4 % | +3.6 % | 208.7 |
| 7 | 04-vanilla-css | 566.1 | 588.4 | 575.2 | 565.2-594.6 | -1.6 % | +2.3 % | 575.2 |
| 8 | 05-htmx-css | 214.0 | 215.5 | 201.6 | 196.9-220.9 | +6.2 % | +6.9 % | 203.1 |
| 9 | 05-htmx-css device-panel | 216.9 | 200.2 | 212.9 | 198.7-236.6 | +1.9 % | -6.0 % | 212.9 |
| 10 | 03-luxel-dom | 208.1 | 204.4 | 210.3 | 203.4-224.2 | -1.0 % | -2.8 % | 209.9 |
| 11 | 03-luxel-dom device-panel | 274.2 | 203.1 | 214.6 | 200.6-236.0 | +27.8 % | -5.4 % | 214.6 |
| 12 | 03-luxel-visual | 789.0 | 719.1 | 717.1 | 704.1-732.7 | +10.0 % | +0.3 % | 717.9 |
| 13 | 03-luxel-visual device-panel | 781.1 | 783.2 | 783.4 | 778.4-799.4 | -0.3 % | -0.0 % | 783.2 |
| 14 | 03-luxel-visual-pure | 902.4 | 660.1 | 658.1 | 642.0-716.8 | +37.1 % | +0.3 % | 660.1 |
| 15 | 03-luxel-visual-pure device-panel | 847.5 | 666.6 | 666.5 | 659.6-716.3 | +27.2 % | +0.0 % | 666.6 |
| 16 | 03-luxel-dom guide | 395.7 | 211.6 | 213.0 | 210.1-247.4 | +85.8 % | -0.7 % | 213.0 |
| 17 | 03-luxel-dom agencies | 271.9 | 206.8 | 214.3 | 205.0-239.0 | +26.9 % | -3.5 % | 214.3 |
| 18 | 03-luxel-dom cobranza | 292.5 | 201.2 | 212.5 | 201.5-226.1 | +37.6 % | -5.3 % | 212.5 |
| 19 | 01-react-spa dashboard | 1501.6 | 1214.6 | 1221.6 | 1203.0-1261.4 | +22.9 % | -0.6 % | 1221.6 |
| 20 | 01-react-spa transactions | 1836.6 | 1237.4 | 1244.6 | 1223.2-1274.4 | +47.6 % | -0.6 % | 1244.6 |
| 21 | 02-react-astro dashboard | 445.6 | 373.1 | 370.0 | 359.6-375.8 | +20.4 % | +0.8 % | 370.0 |
| 22 | 02-react-astro transactions | 439.5 | 375.8 | 375.3 | 361.2-392.6 | +17.1 % | +0.1 % | 375.8 |
| 23 | 02-react-astro-css dashboard | 450.7 | 218.8 | 206.9 | 200.6-223.5 | +117.8 % | +5.8 % | 206.9 |
| 24 | 02-react-astro-css transactions | 359.1 | 213.1 | 212.4 | 201.9-222.6 | +69.1 % | +0.3 % | 212.9 |
| 25 | 04-vanilla dashboard | 726.9 | 602.5 | 604.8 | 594.6-616.7 | +20.2 % | -0.4 % | 604.8 |
| 26 | 04-vanilla transactions | 734.5 | 624.3 | 626.6 | 617.1-633.8 | +17.2 % | -0.4 % | 626.6 |
| 27 | 04-vanilla-css dashboard | 884.0 | 603.4 | 575.9 | 570.2-589.5 | +53.5 % | +4.8 % | 576.0 |
| 28 | 04-vanilla-css transactions | 716.8 | 587.0 | 584.1 | 571.8-598.6 | +22.7 % | +0.5 % | 585.4 |
| 29 | 05-htmx dashboard | 411.9 | 386.9 | 374.5 | 371.3-387.7 | +10.0 % | +3.3 % | 374.8 |
| 30 | 05-htmx transactions | 425.2 | 371.7 | 376.1 | 371.5-386.4 | +13.1 % | -1.2 % | 376.1 |
| 31 | 05-htmx-css dashboard | 219.1 | 212.3 | 211.8 | 197.3-236.7 | +3.4 % | +0.2 % | 212.3 |
| 32 | 05-htmx-css transactions | 233.6 | 255.7 | 215.3 | 207.9-247.8 | +8.5 % | +18.8 % | 215.4 |
| 33 | 03-luxel-dom dashboard | 248.4 | 219.6 | 214.4 | 204.5-230.1 | +15.9 % | +2.4 % | 214.9 |
| 34 | 03-luxel-dom transactions | 243.0 | 222.7 | 219.4 | 209.6-255.1 | +10.8 % | +1.5 % | 222.1 |
| 35 | 01-react-spa dashboard @30ms | 1619.8 | 1312.4 | 1294.8 | 1283.5-1317.8 | +25.1 % | +1.4 % | 1296.2 |
| 36 | 01-react-spa transactions @30ms | 1510.0 | 1329.3 | 1310.6 | 1285.6-1498.3 | +15.2 % | +1.4 % | 1310.8 |
| 37 | 01-react-spa @30ms | 1495.8 | 1285.5 | 1267.9 | 1244.6-1298.2 | +18.0 % | +1.4 % | 1268.7 |
| 38 | 02-react-astro dashboard @30ms | 555.9 | 481.4 | 472.0 | 462.7-479.8 | +17.8 % | +2.0 % | 473.1 |
| 39 | 02-react-astro transactions @30ms | 495.8 | 486.4 | 480.7 | 474.1-494.6 | +3.1 % | +1.2 % | 482.3 |
| 40 | 02-react-astro @30ms | 455.7 | 433.3 | 434.5 | 424.4-442.9 | +4.9 % | -0.3 % | 434.5 |
| 41 | 02-react-astro-css dashboard @30ms | 301.8 | 267.5 | 248.8 | 245.2-259.2 | +21.3 % | +7.5 % | 248.8 |
| 42 | 02-react-astro-css transactions @30ms | 297.5 | 269.8 | 260.6 | 243.2-274.9 | +14.2 % | +3.5 % | 261.8 |
| 43 | 02-react-astro-css @30ms | 326.8 | 234.6 | 227.6 | 220.6-240.6 | +43.6 % | +3.1 % | 227.9 |
| 44 | 04-vanilla dashboard @30ms | 661.7 | 672.8 | 659.4 | 643.1-683.1 | +0.4 % | +2.0 % | 659.7 |
| 45 | 04-vanilla transactions @30ms | 686.3 | 670.1 | 669.6 | 638.7-680.3 | +2.5 % | +0.1 % | 669.7 |
| 46 | 04-vanilla @30ms | 671.2 | 623.2 | 636.7 | 622.4-655.8 | +5.4 % | -2.1 % | 636.7 |
| 47 | 04-vanilla-css dashboard @30ms | 801.2 | 664.1 | 668.9 | 659.7-681.3 | +19.8 % | -0.7 % | 668.9 |
| 48 | 04-vanilla-css transactions @30ms | 705.2 | 661.0 | 665.7 | 657.6-688.6 | +5.9 % | -0.7 % | 665.7 |
| 49 | 04-vanilla-css @30ms | 709.5 | 650.5 | 638.9 | 628.6-648.2 | +11.1 % | +1.8 % | 641.0 |
| 50 | 05-htmx dashboard @30ms | 483.2 | 427.9 | 424.3 | 415.5-438.1 | +13.9 % | +0.8 % | 424.5 |
| 51 | 05-htmx transactions @30ms | 440.1 | 420.3 | 424.9 | 415.6-435.8 | +3.6 % | -1.1 % | 424.9 |
| 52 | 05-htmx @30ms | 419.3 | 398.0 | 400.6 | 395.2-410.2 | +4.7 % | -0.6 % | 400.6 |
| 53 | 05-htmx-css dashboard @30ms | 270.6 | 238.7 | 234.3 | 220.6-246.3 | +15.5 % | +1.9 % | 235.3 |
| 54 | 05-htmx-css transactions @30ms | 295.1 | 217.3 | 220.7 | 211.2-241.1 | +33.7 % | -1.5 % | 220.7 |
| 55 | 05-htmx-css @30ms | 224.1 | 231.7 | 225.9 | 216.2-231.9 | -0.8 % | +2.6 % | 225.9 |
| 56 | 03-luxel-dom dashboard @30ms | 327.2 | 297.3 | 298.8 | 285.7-327.2 | +9.5 % | -0.5 % | 298.8 |
| 57 | 03-luxel-dom transactions @30ms | 365.4 | 310.0 | 300.7 | 293.3-340.4 | +21.5 % | +3.1 % | 302.2 |
| 58 | 03-luxel-dom @30ms | 313.6 | 267.8 | 260.8 | 251.1-268.6 | +20.2 % | +2.7 % | 261.3 |
| 59 | 03-luxel-dom guide @30ms | 311.4 | 292.9 | 282.2 | 272.5-345.8 | +10.3 % | +3.8 % | 284.4 |
| 60 | 03-luxel-dom agencies @30ms | 306.6 | 276.2 | 267.0 | 259.4-303.2 | +14.8 % | +3.4 % | 267.2 |
| 61 | 01-react-spa dashboard @100ms | 1563.3 | 1357.5 | 1360.7 | 1351.7-1391.0 | +14.9 % | -0.2 % | 1360.7 |
| 62 | 01-react-spa transactions @100ms | 1464.0 | 1408.5 | 1378.8 | 1366.7-1403.2 | +6.2 % | +2.2 % | 1380.7 |
| 63 | 01-react-spa @100ms | 1455.4 | 1338.7 | 1340.4 | 1321.3-1364.1 | +8.6 % | -0.1 % | 1340.4 |
| 64 | 02-react-astro dashboard @100ms | 648.4 | 553.0 | 540.9 | 528.5-549.7 | +19.9 % | +2.2 % | 541.8 |
| 65 | 02-react-astro transactions @100ms | 625.3 | 557.4 | 555.3 | 542.0-568.0 | +12.6 % | +0.4 % | 556.3 |
| 66 | 02-react-astro @100ms | 549.4 | 505.4 | 506.6 | 493.6-519.7 | +8.4 % | -0.2 % | 506.6 |
| 67 | 02-react-astro-css dashboard @100ms | 337.6 | 322.8 | 322.8 | 310.7-334.5 | +4.6 % | +0.0 % | 322.8 |
| 68 | 02-react-astro-css transactions @100ms | 357.9 | 326.4 | 331.2 | 321.6-344.4 | +8.1 % | -1.4 % | 331.2 |
| 69 | 02-react-astro-css @100ms | 323.0 | 298.9 | 295.1 | 281.4-307.9 | +9.5 % | +1.3 % | 296.0 |
| 70 | 04-vanilla dashboard @100ms | 827.2 | 739.7 | 728.0 | 717.2-744.7 | +13.6 % | +1.6 % | 728.5 |
| 71 | 04-vanilla transactions @100ms | 863.7 | 739.2 | 737.5 | 710.2-753.3 | +17.1 % | +0.2 % | 739.2 |
| 72 | 04-vanilla @100ms | 760.3 | 725.9 | 711.2 | 686.8-734.5 | +6.9 % | +2.1 % | 712.9 |
| 73 | 04-vanilla-css dashboard @100ms | 856.0 | 739.8 | 738.2 | 729.9-750.0 | +16.0 % | +0.2 % | 738.5 |
| 74 | 04-vanilla-css transactions @100ms | 801.2 | 748.9 | 735.2 | 726.1-750.9 | +9.0 % | +1.9 % | 735.5 |
| 75 | 04-vanilla-css @100ms | 796.6 | 723.4 | 711.8 | 701.0-715.5 | +11.9 % | +1.6 % | 712.0 |
| 76 | 05-htmx dashboard @100ms | 516.2 | 502.5 | 498.3 | 487.4-504.6 | +3.6 % | +0.8 % | 498.9 |
| 77 | 05-htmx transactions @100ms | 534.1 | 493.2 | 489.4 | 481.9-501.9 | +9.1 % | +0.8 % | 490.2 |
| 78 | 05-htmx @100ms | 489.4 | 473.4 | 474.7 | 463.9-481.0 | +3.1 % | -0.3 % | 474.7 |
| 79 | 05-htmx-css dashboard @100ms | 318.5 | 303.2 | 298.0 | 289.8-306.9 | +6.9 % | +1.7 % | 299.4 |
| 80 | 05-htmx-css transactions @100ms | 339.6 | 308.0 | 300.7 | 280.4-313.1 | +12.9 % | +2.4 % | 301.6 |
| 81 | 05-htmx-css @100ms | 281.5 | 278.8 | 274.7 | 266.6-283.5 | +2.5 % | +1.5 % | 276.0 |
| 82 | 03-luxel-dom dashboard @100ms | 390.3 | 398.8 | 368.9 | 361.9-396.8 | +5.8 % | +8.1 % | 370.4 |
| 83 | 03-luxel-dom transactions @100ms | 433.6 | 379.4 | 370.9 | 363.1-380.9 | +16.9 % | +2.3 % | 371.4 |
| 84 | 03-luxel-dom @100ms | 354.6 | 331.0 | 334.1 | 322.3-352.6 | +6.1 % | -0.9 % | 334.1 |
| 85 | 03-luxel-dom guide @100ms | 358.3 | 354.2 | 348.5 | 343.2-385.9 | +2.8 % | +1.6 % | 349.7 |
| 86 | 03-luxel-dom agencies @100ms | 363.9 | 366.3 | 341.6 | 332.0-363.8 | +6.5 % | +7.2 % | 342.5 |

## Cold interactive (ms)

| Order | Target | Run 2 | Run 3 | p50 of the other 18 | Range of the other 18 | Run 2 vs p50 | Run 3 vs p50 | p50 of all 20 |
|---|---|---|---|---|---|---|---|---|
| 1 | 01-react-spa | 1257.2 | 1459.5 | 1247.5 | 1214.3-1278.9 | +0.8 % | +17.0 % | 1249.3 |
| 2 | 02-react-astro | 1062.8 | 1095.3 | 1015.9 | 1007.5-1030.7 | +4.6 % | +7.8 % | 1016.0 |
| 3 | 04-vanilla | 439.6 | 544.0 | 423.2 | 419.1-442.1 | +3.9 % | +28.5 % | 424.1 |
| 4 | 05-htmx | 452.3 | 454.0 | 452.2 | 449.4-455.6 | +0.0 % | +0.4 % | 452.3 |
| 5 | 05-htmx device-panel | 464.4 | 572.4 | 466.2 | 464.2-470.1 | -0.4 % | +22.8 % | 466.2 |
| 6 | 02-react-astro-css | 883.8 | 922.4 | 889.7 | 872.2-917.3 | -0.7 % | +3.7 % | 889.7 |
| 7 | 04-vanilla-css | 411.3 | 428.1 | 414.3 | 411.8-443.8 | -0.7 % | +3.3 % | 414.3 |
| 8 | 05-htmx-css | 447.7 | 452.6 | 445.9 | 443.7-452.0 | +0.4 % | +1.5 % | 446.0 |
| 9 | 05-htmx-css device-panel | 461.0 | 452.6 | 452.1 | 448.0-462.2 | +2.0 % | +0.1 % | 452.2 |
| 10 | 03-luxel-dom | 431.1 | 423.3 | 420.5 | 411.7-428.3 | +2.5 % | +0.7 % | 420.6 |
| 11 | 03-luxel-dom device-panel | 704.6 | 436.4 | 437.5 | 428.8-447.1 | +61.1 % | -0.3 % | 437.5 |
| 12 | 03-luxel-visual | 795.4 | 724.2 | 724.3 | 716.8-739.4 | +9.8 % | -0.0 % | 724.3 |
| 13 | 03-luxel-visual device-panel | 788.0 | 795.1 | 795.5 | 786.8-811.0 | -0.9 % | -0.1 % | 795.4 |
| 14 | 03-luxel-visual-pure | 899.5 | 673.5 | 666.9 | 646.1-725.5 | +34.9 % | +1.0 % | 667.9 |
| 15 | 03-luxel-visual-pure device-panel | 851.3 | 674.3 | 673.9 | 672.0-724.0 | +26.3 % | +0.1 % | 674.3 |
| 16 | 03-luxel-dom guide | 536.7 | 451.2 | 444.2 | 435.5-488.5 | +20.8 % | +1.6 % | 445.5 |
| 17 | 03-luxel-dom agencies | 747.0 | 441.0 | 438.2 | 429.9-444.4 | +70.5 % | +0.6 % | 438.5 |
| 18 | 03-luxel-dom cobranza | 505.0 | 444.2 | 444.5 | 442.5-486.8 | +13.6 % | -0.1 % | 444.5 |
| 19 | 01-react-spa dashboard | 1604.9 | 1248.9 | 1256.1 | 1240.8-1295.4 | +27.8 % | -0.6 % | 1256.1 |
| 20 | 01-react-spa transactions | 1909.0 | 1286.5 | 1282.6 | 1265.1-1314.8 | +48.8 % | +0.3 % | 1286.5 |
| 21 | 02-react-astro dashboard | 1354.9 | 1006.3 | 1007.4 | 999.2-1013.8 | +34.5 % | -0.1 % | 1007.4 |
| 22 | 02-react-astro transactions | 1940.9 | 1009.6 | 1010.5 | 1003.1-1055.2 | +92.1 % | -0.1 % | 1010.5 |
| 23 | 02-react-astro-css dashboard | 1615.0 | 869.2 | 870.7 | 859.3-897.5 | +85.5 % | -0.2 % | 870.7 |
| 24 | 02-react-astro-css transactions | 1451.8 | 893.3 | 877.5 | 865.6-889.6 | +65.4 % | +1.8 % | 877.6 |
| 25 | 04-vanilla dashboard | 546.6 | 447.1 | 446.2 | 436.7-451.5 | +22.5 % | +0.2 % | 446.2 |
| 26 | 04-vanilla transactions | 552.0 | 459.3 | 456.9 | 450.2-467.2 | +20.8 % | +0.5 % | 457.2 |
| 27 | 04-vanilla-css dashboard | 640.0 | 443.5 | 419.1 | 416.9-426.8 | +52.7 % | +5.8 % | 419.3 |
| 28 | 04-vanilla-css transactions | 515.1 | 424.0 | 421.3 | 417.4-428.2 | +22.3 % | +0.6 % | 423.4 |
| 29 | 05-htmx dashboard | 575.0 | 468.3 | 467.4 | 465.7-474.9 | +23.0 % | +0.2 % | 468.1 |
| 30 | 05-htmx transactions | 608.0 | 468.3 | 468.2 | 467.1-473.6 | +29.9 % | +0.0 % | 468.3 |
| 31 | 05-htmx-css dashboard | 458.0 | 447.3 | 446.3 | 443.8-461.0 | +2.6 % | +0.2 % | 446.5 |
| 32 | 05-htmx-css transactions | 474.7 | 446.3 | 446.6 | 443.2-454.9 | +6.3 % | -0.1 % | 446.6 |
| 33 | 03-luxel-dom dashboard | 621.2 | 446.2 | 446.1 | 443.6-452.3 | +39.3 % | +0.0 % | 446.1 |
| 34 | 03-luxel-dom transactions | 468.0 | 490.7 | 447.2 | 445.3-487.4 | +4.7 % | +9.7 % | 447.3 |
| 35 | 01-react-spa dashboard @30ms | 1667.3 | 1347.3 | 1327.6 | 1289.3-1346.5 | +25.6 % | +1.5 % | 1328.1 |
| 36 | 01-react-spa transactions @30ms | 1567.3 | 1374.4 | 1350.5 | 1321.5-1551.9 | +16.1 % | +1.8 % | 1357.4 |
| 37 | 01-react-spa @30ms | 1533.4 | 1309.0 | 1294.7 | 1258.7-1334.2 | +18.4 % | +1.1 % | 1294.8 |
| 38 | 02-react-astro dashboard @30ms | 1244.1 | 1133.1 | 1113.4 | 1103.0-1149.0 | +11.7 % | +1.8 % | 1115.6 |
| 39 | 02-react-astro transactions @30ms | 1294.4 | 1135.1 | 1131.6 | 1115.6-1182.1 | +14.4 % | +0.3 % | 1133.2 |
| 40 | 02-react-astro @30ms | 1281.4 | 1089.0 | 1088.5 | 1075.9-1104.0 | +17.7 % | +0.0 % | 1088.8 |
| 41 | 02-react-astro-css dashboard @30ms | 1001.1 | 916.5 | 904.8 | 900.4-920.3 | +10.6 % | +1.3 % | 905.6 |
| 42 | 02-react-astro-css transactions @30ms | 1087.1 | 978.9 | 937.5 | 915.4-995.7 | +16.0 % | +4.4 % | 960.0 |
| 43 | 02-react-astro-css @30ms | 1024.1 | 909.8 | 898.4 | 884.1-919.7 | +14.0 % | +1.3 % | 899.0 |
| 44 | 04-vanilla dashboard @30ms | 436.4 | 437.1 | 433.3 | 419.7-446.8 | +0.7 % | +0.9 % | 433.7 |
| 45 | 04-vanilla transactions @30ms | 463.3 | 447.8 | 445.8 | 422.2-453.7 | +3.9 % | +0.4 % | 446.4 |
| 46 | 04-vanilla @30ms | 470.3 | 430.5 | 441.2 | 421.8-452.6 | +6.6 % | -2.4 % | 441.2 |
| 47 | 04-vanilla-css dashboard @30ms | 511.6 | 440.7 | 440.5 | 435.5-448.3 | +16.1 % | +0.0 % | 440.6 |
| 48 | 04-vanilla-css transactions @30ms | 486.2 | 445.3 | 443.8 | 438.4-457.9 | +9.6 % | +0.3 % | 444.9 |
| 49 | 04-vanilla-css @30ms | 502.8 | 446.3 | 441.7 | 437.6-450.8 | +13.8 % | +1.0 % | 441.8 |
| 50 | 05-htmx dashboard @30ms | 615.9 | 518.1 | 509.5 | 506.5-520.4 | +20.9 % | +1.7 % | 509.8 |
| 51 | 05-htmx transactions @30ms | 535.6 | 512.5 | 507.4 | 504.7-512.9 | +5.6 % | +1.0 % | 507.4 |
| 52 | 05-htmx @30ms | 504.8 | 488.8 | 485.6 | 483.5-491.8 | +4.0 % | +0.7 % | 485.7 |
| 53 | 05-htmx-css dashboard @30ms | 577.6 | 498.2 | 493.6 | 490.4-503.6 | +17.0 % | +0.9 % | 495.0 |
| 54 | 05-htmx-css transactions @30ms | 699.0 | 500.7 | 500.7 | 497.8-510.0 | +39.6 % | +0.0 % | 500.7 |
| 55 | 05-htmx-css @30ms | 475.9 | 467.7 | 466.0 | 463.2-472.6 | +2.1 % | +0.4 % | 466.3 |
| 56 | 03-luxel-dom dashboard @30ms | 661.8 | 520.4 | 509.7 | 504.5-516.9 | +29.8 % | +2.1 % | 510.3 |
| 57 | 03-luxel-dom transactions @30ms | 584.6 | 553.0 | 511.9 | 506.5-558.4 | +14.2 % | +8.0 % | 512.1 |
| 58 | 03-luxel-dom @30ms | 523.7 | 476.4 | 472.8 | 468.3-481.3 | +10.8 % | +0.8 % | 472.8 |
| 59 | 03-luxel-dom guide @30ms | 576.5 | 534.2 | 490.8 | 486.6-534.2 | +17.5 % | +8.8 % | 492.6 |
| 60 | 03-luxel-dom agencies @30ms | 595.5 | 484.8 | 480.9 | 476.2-529.8 | +23.8 % | +0.8 % | 481.6 |
| 61 | 01-react-spa dashboard @100ms | 1606.1 | 1398.8 | 1394.8 | 1386.0-1422.8 | +15.1 % | +0.3 % | 1396.3 |
| 62 | 01-react-spa transactions @100ms | 1507.6 | 1443.0 | 1418.1 | 1411.4-1450.7 | +6.3 % | +1.8 % | 1420.0 |
| 63 | 01-react-spa @100ms | 1498.3 | 1367.5 | 1355.7 | 1333.6-1383.9 | +10.5 % | +0.9 % | 1355.8 |
| 64 | 02-react-astro dashboard @100ms | 1332.5 | 1195.1 | 1182.2 | 1174.8-1204.1 | +12.7 % | +1.1 % | 1183.1 |
| 65 | 02-react-astro transactions @100ms | 1386.4 | 1206.5 | 1194.6 | 1186.8-1253.1 | +16.1 % | +1.0 % | 1196.1 |
| 66 | 02-react-astro @100ms | 1392.1 | 1169.0 | 1155.4 | 1146.2-1224.6 | +20.5 % | +1.2 % | 1155.7 |
| 67 | 02-react-astro-css dashboard @100ms | 1233.1 | 1004.4 | 976.7 | 965.4-1009.4 | +26.3 % | +2.8 % | 980.5 |
| 68 | 02-react-astro-css transactions @100ms | 1203.5 | 1035.6 | 1025.7 | 981.4-1050.5 | +17.3 % | +1.0 % | 1027.0 |
| 69 | 02-react-astro-css @100ms | 1037.3 | 971.2 | 954.3 | 948.1-976.4 | +8.7 % | +1.8 % | 955.8 |
| 70 | 04-vanilla dashboard @100ms | 507.3 | 436.2 | 431.7 | 426.1-436.5 | +17.5 % | +1.0 % | 431.7 |
| 71 | 04-vanilla transactions @100ms | 563.8 | 443.8 | 446.3 | 423.6-456.9 | +26.3 % | -0.6 % | 446.3 |
| 72 | 04-vanilla @100ms | 474.9 | 450.1 | 439.7 | 422.7-456.9 | +8.0 % | +2.4 % | 442.0 |
| 73 | 04-vanilla-css dashboard @100ms | 529.3 | 438.2 | 438.9 | 434.2-448.1 | +20.6 % | -0.2 % | 438.9 |
| 74 | 04-vanilla-css transactions @100ms | 485.7 | 447.8 | 441.6 | 437.2-447.5 | +10.0 % | +1.4 % | 442.4 |
| 75 | 04-vanilla-css @100ms | 526.6 | 444.6 | 440.0 | 435.4-446.9 | +19.7 % | +1.0 % | 440.1 |
| 76 | 05-htmx dashboard @100ms | 615.8 | 589.1 | 581.1 | 577.1-586.9 | +6.0 % | +1.4 % | 581.3 |
| 77 | 05-htmx transactions @100ms | 712.1 | 581.2 | 577.6 | 573.9-588.1 | +23.3 % | +0.6 % | 577.9 |
| 78 | 05-htmx @100ms | 570.0 | 559.9 | 556.1 | 552.0-561.0 | +2.5 % | +0.7 % | 556.3 |
| 79 | 05-htmx-css dashboard @100ms | 602.1 | 569.7 | 566.2 | 563.1-573.8 | +6.3 % | +0.6 % | 566.4 |
| 80 | 05-htmx-css transactions @100ms | 643.5 | 571.3 | 568.6 | 565.3-573.9 | +13.2 % | +0.5 % | 568.8 |
| 81 | 05-htmx-css @100ms | 556.4 | 539.1 | 538.5 | 535.7-543.2 | +3.3 % | +0.1 % | 538.5 |
| 82 | 03-luxel-dom dashboard @100ms | 706.2 | 585.6 | 581.2 | 577.4-585.7 | +21.5 % | +0.8 % | 581.4 |
| 83 | 03-luxel-dom transactions @100ms | 765.5 | 620.7 | 579.5 | 575.9-623.7 | +32.1 % | +7.1 % | 580.4 |
| 84 | 03-luxel-dom @100ms | 564.5 | 545.1 | 542.5 | 539.5-551.6 | +4.1 % | +0.5 % | 542.8 |
| 85 | 03-luxel-dom guide @100ms | 672.9 | 567.0 | 561.0 | 558.1-618.0 | +19.9 % | +1.1 % | 561.1 |
| 86 | 03-luxel-dom agencies @100ms | 646.8 | 551.9 | 554.2 | 548.0-601.4 | +16.7 % | -0.4 % | 554.2 |

