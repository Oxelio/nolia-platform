import base from "@architecture/eslint-config";
import react from "@architecture/eslint-config/react-vite";
import architecture, {
  webAdvisory,
} from "@architecture/eslint-config/architecture";

export default [...base, ...react, ...architecture, ...webAdvisory];
