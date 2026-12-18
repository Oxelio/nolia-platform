import base from "@architecture/eslint-config";
import architecture, {
  foundationAdvisory,
} from "@architecture/eslint-config/architecture";

export default [...base, ...architecture, ...foundationAdvisory];
