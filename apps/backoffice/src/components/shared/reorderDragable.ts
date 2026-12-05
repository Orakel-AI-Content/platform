// Ecme v1.3.10 (e5f9a1d): src/utils/reorderDragable.ts
// Adaptado (#1142): vem inteiro, com o caminho entre listas, para manter a API do template; a
// `DraggableTable` usa só o caminho de uma lista. Item ausente na origem não muda nada.
import reoderArray from './reoderArray';
import type { DraggableLocation } from '@hello-pangea/dnd';

export const reorderDragable = <T extends Record<string, unknown[]>>({
  quoteMap,
  source,
  destination,
}: {
  quoteMap: T;
  source: DraggableLocation;
  destination: DraggableLocation;
}): { quoteMap: T } => {
  const current = [...(quoteMap[source.droppableId] ?? [])];
  const next = [...(quoteMap[destination.droppableId] ?? [])];
  const target = current[source.index];

  // moving to same list
  if (source.droppableId === destination.droppableId) {
    const reordered = reoderArray(current, source.index, destination.index);
    return { quoteMap: { ...quoteMap, [source.droppableId]: reordered } };
  }
  if (target === undefined) return { quoteMap };
  current.splice(source.index, 1);
  next.splice(destination.index, 0, target);
  return {
    quoteMap: {
      ...quoteMap,
      [source.droppableId]: current,
      [destination.droppableId]: next,
    },
  };
};

export default reorderDragable;
