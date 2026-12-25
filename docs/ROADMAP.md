# Roadmap

As of 26 December 2026. Setup is in the [README](../README.md), the design in [ARCHITECTURE.md](ARCHITECTURE.md), security notes in [SECURITY.md](SECURITY.md).

## Done

- **Gmail sync:** read-only access, by hand and every 3 hours. Each email is imported once, and deleting it in Gmail never changes the history here.
- **Reading emails:** built-in rules first. An optional AI model, with your own key, handles the unclear ones, fills gaps or suggests changes.
- **Applications:** status history with a "Why?" for each automatic change, manual edits that a sync never overwrites, stars, notes, search, filters and CSV export.
- **Review:** lists for unclear emails, possible duplicates, suggested changes and emails the AI ignored.
- **Duplicates:** the same job from two emails becomes one application, also when its title is written a little differently.
- **Deadlines:** read from emails and listed soonest first, with a link that fills in a Google Calendar event. Confirmation that a test or interview was handed in closes them.
- **Demo:** the whole app with fictional data, without an account.

## Known limits

- Accounts are by invitation only.
- The Google app is in Testing mode, so Gmail has to be reconnected every 7 days.
- The rules are made for common English-language emails. Unusual ones go to Needs review.
- Some career-site emails are only found through words in their subject.
- Emails that sum up several jobs are skipped, because they often name only one.
- Deadlines can be missed or read wrongly. The email itself is what counts.
- There is no button to delete an account yet; the admin does it.

## Next

- **Learn from corrections:** turn a correction into a narrow rule for similar emails. Designed in [learned-rules-design.md](learned-rules-design.md), not built.
- **Browser button:** save the open job page as an application.
- **Email reminders** before a deadline, once the app has its own domain. Gmail access stays read-only.
