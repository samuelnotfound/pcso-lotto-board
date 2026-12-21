# PCSO Lotto Results Board

A responsive results display for phones, PCs, and TVs. Games scheduled today are highlighted. The shop countdowns stop at 1:45 PM, 4:45 PM and 8:30 PM Philippine time. “Closed” stays visible until the corresponding 2 PM, 5 PM or 9 PM draw. Today's 2D and 3D results appear above yesterday's results. The other games show today's draw or their next scheduled date, with the last published winning combination underneath.

## Enter a missing result

Select **Enter results** on the board or expand **Enter results manually** in the pubmat creator. Choose the date, time and game. After draw time you can fill in missing numbers, prize or winner count. Leave unknown values blank. Save to update the board and poster in this browser. Choose the same draw to edit or remove the entry.

Manual entries stay in local browser storage and are available for the same 14-day lookback as the poster. They are labeled in the poster and flagged on the board. Source data takes priority, and conflicting draws stay blocked. Manual details only accompany matching numbers. Downloaded images keep the information shown at export time.

Use **Display** on the board or the checkboxes below **Post size** in the creator to hide prizes, winners or both. Each page saves its own display preferences in this browser. Hiding details preserves the values.

GitHub Actions checks the official PCSO LottoMatik archive and supplementary published results every five minutes around the three daily draw times, with hourly checks between draws. GitHub Pages serves the static board and validated JSON. The browser checks the published JSON, Lotto Tayo's latest feed and the early digit feed once a minute, independently. It retains recent verified results during connection interruptions and resumes polling when the display returns from sleep. Each Philippine calendar day, the workflow saves a public result snapshot in the repository to recover after a runner cache eviction. GitHub can delay scheduled jobs, especially under load.

The public site displays only national Lotto draw results, public game schedules, and public logos. Official PCSO announcements prevail. Results can arrive after the draw depending on source publication and GitHub Actions scheduling.

## Local development

Run `python scripts/publish_results.py`, then `python -m http.server 8000 --directory site`.

## Deployment

Enable GitHub Pages with GitHub Actions as its publishing source. Run the Update and publish lotto results workflow manually to trigger an immediate refresh.

Source references:
- [PCSO LottoMatik](https://lottomatik.pcso.gov.ph/lotto-results)
- [PCSO result search](https://www.pcso.gov.ph/SearchLottoResult.aspx)
- [Daily Tribune](https://tribune.net.ph/lotto-results)
- [GMA News](https://www.gmanetwork.com/news/lotto/)
- [Lotto Tayo JSON feed](https://lottotayo.ph/widget)
- [PCSO draw schedule, Annual Report 2025](https://www.pcso.gov.ph/pcsofiles/transparency/02/Annual%20Report%202025%20%2820260901%29.pdf#page=91)

Independent display. 18+ Play responsibly.
