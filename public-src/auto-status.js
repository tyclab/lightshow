/** What the auto show, the live director, is doing: `id` for the badge, `text` to show, `title` for why. */
export function autoStatus(s) {
  const live = s.live;
  const director = live && live.director;
  if (director && director.active) {
    return { id: 'playing', text: 'By ear', title: director.silent ? 'Silence: dark until the music comes back'
      : director.holding ? 'Holding a look picked by hand until the next change' : 'Answering what the live input hears' };
  }
  if (!live || !live.listening) return { id: 'idle', text: 'Live input not listening', title: 'Turn the live input on under Music, Live input: the auto show plays what it hears' };
  return { id: 'idle', text: 'Idle', title: 'Start it with the Auto show switch in the header' };
}
