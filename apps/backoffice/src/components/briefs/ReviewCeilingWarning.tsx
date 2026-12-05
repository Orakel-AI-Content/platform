import Alert from '@/components/ui/Alert';

// Aviso do teto na confirmação do disparo avulso (workspace#170, R4): o avulso não respeita o
// teto da fila de revisão, então só avisa, e a pessoa decide.

export function ReviewCeilingWarning({ className }: { className?: string }) {
  return (
    <Alert type="warning" showIcon duration={0} className={className}>
      A fila de revisão do site está no teto. A rodada diária não dispara nada assim, mas este
      disparo acontece mesmo assim e acrescenta mais um artigo à revisão.
    </Alert>
  );
}
