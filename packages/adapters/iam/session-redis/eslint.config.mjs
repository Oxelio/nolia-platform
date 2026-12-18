import base from "@architecture/eslint-config";
import architecture, {
  adapterAdvisory,
} from "@architecture/eslint-config/architecture";

export default [...base, ...architecture, ...adapterAdvisory];
