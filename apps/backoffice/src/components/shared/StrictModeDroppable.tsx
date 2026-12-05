// Ecme v1.3.10 (e5f9a1d): src/components/shared/StrictModeDroppable.tsx
// O Next roda em StrictMode no desenvolvimento: o `Droppable` só monta depois do primeiro quadro,
// como no template.
'use client';

import { useEffect, useState } from 'react';
import { Droppable } from '@hello-pangea/dnd';
import type { DroppableProps } from '@hello-pangea/dnd';

const StrictModeDroppable = ({ children, ...props }: DroppableProps) => {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    const animation = requestAnimationFrame(() => setEnabled(true));

    return () => {
      cancelAnimationFrame(animation);
      setEnabled(false);
    };
  }, []);

  if (!enabled) {
    return null;
  }

  return <Droppable {...props}>{children}</Droppable>;
};

export default StrictModeDroppable;
