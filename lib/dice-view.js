export function diceSummary(game) {
  return {
    id: game._id.toHexString(),
    status: game.status,
    hostId: game.hostId,
    players: game.players.map(({ userId, username, dice, forfeited }) => ({
      userId,
      username,
      diceCount: game.status === 'waiting' ? 5 : dice.length,
      forfeited: Boolean(forfeited)
    })),
    round: game.round,
    turn: game.turn,
    bid: game.bid,
    lastReveal: game.lastReveal,
    graceDeadline: game.graceDeadline,
    winnerId: game.winnerId,
    revision: game.revision,
    updatedAt: game.updatedAt
  };
}

export function diceView(game, userId, online) {
  const view = diceSummary(game);
  view.yourSeat = game.players.findIndex((player) => player.userId === userId);
  view.yourDice = view.yourSeat < 0 ? [] : [...game.players[view.yourSeat].dice];
  view.players = view.players.map((player) => ({
    ...player,
    online: online.has(player.userId)
  }));
  return view;
}
