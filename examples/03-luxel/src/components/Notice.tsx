import { Status } from '@luxel-framework/ui';

/** The lab's notice area: a status zone with the shared notice styles. */
export function Notice({ id }: { id: string }) {
  return <Status id={id} errorClassName="notice notice--error" successClassName="notice notice--success" />;
}
