import DuplicatesPage from './DuplicatesPage';

/** Empty files and folders: its own page, sharing the scan machinery of Duplicate files. */
export default function EmptyItemsPage() {
  return <DuplicatesPage purpose="empty" />;
}
