export function summary(game, userId) {
  const seat = game.players.findIndex((player) => player.id === userId);
  return {
    id: game._id.toHexString(),
    status: game.status,
    players: game.players.map((p) => p.username),
    you: seat < 0 ? null : seat,
    turn: game.turn,
    winner: game.winner,
    updatedAt: game.updatedAt,
    lastShot: game.lastShot
  };
}

function boardView(board, own) {
  const ships = board.ships.map(({ name, length, cells }) => {
    const sunk = cells.every(({ x, y }) => board.shots[y][x] === 'hit');
    return own || sunk ? { name, length, sunk, cells } : { name, length, sunk };
  });
  return { size: board.size, shots: board.shots, ships };
}

export function gameView(game, userId) {
  const view = summary(game, userId);
  if (game.status === 'waiting') {
    view.boards = view.you === 0 ? [boardView(game.boards[0], true)] : [];
  } else {
    view.boards = game.boards.map((board, index) => boardView(board, index === view.you));
  }
  return view;
}
