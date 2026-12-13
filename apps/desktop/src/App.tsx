import { ErrorBoundary } from "./components/ErrorBoundary";
import { Workbench } from "./components/layout/Workbench";
import { useThemeSync } from "./theme";

export function App() {
  useThemeSync();
  return (
    <ErrorBoundary>
      <Workbench />
    </ErrorBoundary>
  );
}
