# Can a map help someone discover an employer?

A useful visit could last 45 seconds. Someone starts with a role in Madrid,
finds an employer in Getafe they would never have typed, saves one posting
and goes back to Madrid with their place in the results intact. They should
be able to explain why they saved it and what remains uncertain.

## What to borrow from games and maps

| What we learned | Choice in this experiment | What could go wrong |
| --- | --- | --- |
| In a [254-player experiment](https://doi.org/10.1145/3474698), environmental cues encouraged exploration. Explicit goals and rewards changed their effect. | Keep direct job search and a result list available throughout. Let nearby names and real vacancies invite detours. | Someone looking for one employer has to play with the map to get the same answer. |
| [Nintendo's level designers at CEDEC](https://www.ndw.jp/post-1121/) describe giving people several interesting places to head toward after testing a more prescribed path. | One readable job per featured town. Open a nearby card without travelling to that city. Keep other pins accessible. | A cluster of logos becomes an ad wall or implies a precise office location. |
| [Ryan, Rigby and Przybylski](https://selfdeterminationtheory.org/SDT/documents/2006_RyanRigbyPrzybylski_MandE.pdf) found links between enjoyment, autonomy and a sense of competence in games. | No autoplay, timers, streaks or surprise filter changes. Close or go Back to undo a detour. | A busy interface makes people afraid of losing their search. |
| [Research on compact cues in navigation](https://jheer.org/publications/2007-ScentedWidgets-InfoVis.pdf) found more discoveries with unfamiliar data. That advantage faded with familiarity. | Show what a wider radius adds before applying it. Reserve detailed instructions for the visitor who asks. | Counting a vacancy once per town exaggerates the benefit of exploring. |
| A [landmark review](https://link.springer.com/article/10.1007/s10339-021-01012-x) supports references near decisions. A [meta-analysis of 33 experiments](https://journals.sagepub.com/doi/10.1177/17470218231185121) found a modest advantage for active exploration in learning spatial layouts. | A few rivers, roads, stations and familiar landmarks give orientation. City pins and job labels get first choice of space. | New layers hide the jobs or moving labels break the visitor’s mental map. |

These studies inform the design. None measured a career-ops outcome.

## Why compare towns by time?

[Research on local labour markets](https://personal.lse.ac.uk/petrongo/Manning_Petrongolo_2017_all.pdf)
found that vacancy attractiveness fell with distance. In practice, another
town across a bay may be a short straight line and a long drive. A comparison
between centres gives a reason to consider a different town. It cannot
establish a daily commute to a particular office.

[TravelTime reports a 10% increase in applications at Totaljobs](https://traveltime.com/case-study/stepstone-increase-conversions-traveltime-api).
This is a vendor case study of a different product with personal origins
and multiple transport modes. The percentage is not a forecast for the map.
A [Job Today design case](https://www.vrntsv.design/cases/job-today) also
describes interviews about the importance of distance for shift workers.

## How to test the idea with people

Use a fixed catalog edition and two versions of the same search. One version
has the standard list and map. The other adds the city context, nearby
postings and the driving comparison. Alternate version order and give each
person different, comparable cities so they cannot just repeat a remembered
answer. Include both familiar and unfamiliar areas. Use volunteers and a
small pilot to find usability problems before deciding on a larger test.

1. With a specific role and city, find a relevant posting. Measure time to
   the first useful posting and whether the visitor needed help.
2. With the same profession, look for a realistic alternative nearby. Ask
   which employer they would have missed, why the role fits and which
   assumptions they would verify before applying.
3. Save a posting in another city. Return to the original results and
   identify the active city, filters and selected distance or drive time.
4. Switch from a radius to drive time. Before applying a new limit,
   ask which jobs are still in the list. Ask what the time estimate,
   the plus sign and the totals mean. Include a multi-location posting
   and a town on a different island.

The main outcome is the share of people who find a plausible new employer
and can explain the match. Record whether they can undo a detour and the
time and errors on the directed task. Treat an assumed office pin, ferry
connection or rush-hour guarantee as a failure even if the visitor saves
a job. Check reading and interaction on small screens, by keyboard and
with reduced motion. More pans, longer sessions and extra clicks alone
are poor measures of success.

This is a proposed study. The preview adds no analytics events, session
identifiers, location prompts or network calls to a routing provider. A
moderator can record task outcomes without collecting names, home addresses,
CVs, job URLs or search histories.
