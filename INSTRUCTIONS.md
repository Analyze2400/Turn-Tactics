# Tank Turn Tactics: UI/UX Build Reference

A working reference for building a polished, new-player-friendly, visually engaging version of Tank Turn Tactics.

---

## 1. Background

**Tank Turn Tactics** is a prototype from Halfbrick Studios, the Australian developer behind Jetpack Joyride and Fruit Ninja. Luke Muscat, who also created Jetpack Joyride, gave a Game Developers Conference talk about it in 2013.

It started as a physical game played internally by studio employees, and it was banned because of its impact on workplace morale. It was also featured in a 2021 People Make Games documentary.

### Core mechanics

- Turn-based game on a grid, one tank per player.
- Players earn **action points (AP)** over time.
- AP can be spent to **move**, **shoot**, or **boost range**.
- AP can be **gifted to other players**.

### Why it's compelling

Gifting AP lets players form alliances, which leads to factions and betrayals. The social drama is the real hook of the game, more than the tactics on the grid.

### Why a new version needs a strong UI

Many versions already exist, mostly Discord bots or bare-bones pages. They tend to share the same problems:

- New players can't tell what's happening or why.
- The alliances and betrayals are buried in chat logs.

---

## 2. Design decisions made so far

| Decision | Choice |
|---|---|
| Pacing | **Slow-burn**: AP accrues over time, and actions resolve overnight. No live turns. |
| Primary goal | Professional UI that is new-player friendly and visually engaging |
| Key appeal | The suspense of not knowing what happened until it resolves |

### What slow-burn means for the UI

- Players check in occasionally, so the **recap** is the most important screen in the game.
- The reveal of overnight results should be designed as a moment, not just a log.
- Notifications should draw people back without spoiling the outcome.
- Players need to know what the board looked like when they last checked.

---

## 3. UI/UX principles

### 3.1 Make the board instantly readable

- Identify each tank by more than color alone: color plus a shape, icon, or name label. This also helps colorblind players.
- Show HP as pips on the tank itself.
- Show AP and range in a persistent HUD for your own tank.
- Selecting a tank should highlight its movement and firing range on the grid, with fog or dimming outside it.
- Support zoom and pan, since boards can get big.

### 3.2 Show consequences before the player commits

- Hovering over an action should preview its cost and outcome, for example "Shoot Dana: 1 AP, she drops to 1 HP."
- Gray out actions the player can't afford and say why, rather than hiding them.
- Add a confirm step for irreversible actions, especially shooting or gifting to someone you've allied with.

> **Slow-burn note:** because results land overnight, previews and confirmations matter even more. Players can't see an immediate result to tell them they made a mistake.

### 3.3 Teach through play, not text

- Build a short interactive tutorial on a small sandbox board with bot opponents.
- Introduce one mechanic at a time: move, shoot, then upgrade range, then gifting.
- Use contextual tooltips and progressive disclosure instead of a rules wall.
- Keep a "?" reference one tap away.

### 3.4 Make events legible and dramatic

- Animate moves, shots, hits, and deaths. Short animations and sound do a lot of work.
- Add a **"while you were away" recap**, which is essential for this format. Replay the key events visually rather than just listing them.
- Keep an event feed with filters, such as "involving me" or "gifts and betrayals."

> **Slow-burn note:** treat the overnight resolution as the main event. Consider a "reveal" flow when a player opens the app after a resolution: a replay of what happened, with events involving them highlighted first.

### 3.5 Build the social layer into the interface

- Put gifting, alliances, and a chat or diplomacy panel front and center.
- Consider an alliance graph or timeline showing who has been helping whom, and highlight betrayals when they happen. It turns the drama into something spectators can follow too.
- Give eliminated players something to do, like spectating or voting, so they stay engaged.

### 3.6 Pick a distinct visual identity

Choose one direction and commit. Options:

- Tactical radar or CRT look
- Toy-diorama style
- Clean flat vector

A consistent palette, typography, and motion language reads as "professional" more than any single feature does.

### 3.7 Design mobile-first

- Players will check in on their phones.
- Use large tap targets and a bottom action bar.
- Use a layout where the board and your HUD fit on one screen.

### 3.8 Accessibility

- Colorblind-safe palettes
- A reduced-motion option
- Keyboard navigation

---

## 4. Tech suggestions

- **Rendering:** SVG or CSS Grid is fine for small boards. For larger boards with lots of animation, PixiJS or Canvas will scale better.
- **Real-time updates:** WebSockets keep the board and feed live while a player has the app open.

> **Slow-burn note:** since actions resolve on a schedule, you'll also need a scheduled job or worker to run the resolution step, plus a persistent event log that the recap can replay from.

---

## 5. Build checklist

Use this to track progress.

**Foundation**
- [ ] Grid board rendering with zoom and pan
- [ ] Tank identification (color plus shape/icon/label)
- [ ] HP pips on tanks
- [ ] Persistent HUD (AP, range, HP)

**Actions**
- [ ] Range highlighting on selection
- [ ] Action preview on hover (cost and outcome)
- [ ] Disabled actions with explanations
- [ ] Confirmation for irreversible actions

**Onboarding**
- [ ] Interactive tutorial on a sandbox board with bots
- [ ] Contextual tooltips
- [ ] "?" rules reference

**Events and feedback**
- [ ] Move, shot, hit, and death animations
- [ ] "While you were away" recap with visual replay
- [ ] Filterable event feed
- [ ] Sound design

**Social layer**
- [ ] Gifting UI
- [ ] Alliances and chat/diplomacy panel
- [ ] Alliance graph or timeline
- [ ] Betrayal highlighting
- [ ] Spectator mode and activities for eliminated players

**Polish**
- [ ] Chosen visual identity applied consistently
- [ ] Mobile-first layout tested on phone screens
- [ ] Colorblind-safe palette
- [ ] Reduced-motion option
- [ ] Keyboard navigation

**Slow-burn specifics**
- [ ] Scheduled overnight resolution job
- [ ] Persistent event log for replay
- [ ] Notifications that bring players back without spoilers

---

## 6. Open questions

- What visual identity fits best (radar/CRT, diorama, flat vector)?
- How often does AP accrue, and when does resolution run?
- Which notification channels will players get (push, email, Discord)?
