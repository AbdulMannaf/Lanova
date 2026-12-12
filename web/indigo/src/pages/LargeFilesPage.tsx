import DuplicatesPage from './DuplicatesPage';

/** Large files: its own page under Clean up, sharing the scan machinery of Duplicate files. */
export default function LargeFilesPage() {
  return <DuplicatesPage purpose="large" />;
}
