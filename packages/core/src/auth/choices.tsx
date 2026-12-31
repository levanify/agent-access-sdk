/** The parts of a form that say for whom an app works, and in which products. */
import type { Choice, Product } from "../directory/types.ts";

/** An agent works for one organization, so that nothing of another can end up there. */
export function WorksFor({
  organizations,
  businessOnly = false,
}: {
  businessOnly?: boolean;
  organizations: { id: string; name: string }[];
}) {
  if (!organizations.length) return null;
  return (
    <fieldset>
      <legend>It works for</legend>
      {organizations.map(({ id, name }, index) => (
        <label class="choice">
          <input type="radio" name="organization" value={id} checked={index === 0} />
          <span>{name}</span>
        </label>
      ))}
      {!businessOnly && (
        <label class="choice">
          <input type="radio" name="organization" value="" />
          <span>
            Only me
            <small>
              What is yours alone, and what people outside your organizations shared with you.
            </small>
          </span>
        </label>
      )}
    </fieldset>
  );
}

export function Products({ choices }: { choices: Choice[] }) {
  if (!choices.length) return <p>No products available. Ask your organization for access.</p>;
  return (
    <fieldset>
      <legend>It works for</legend>
      {choices.length > 1 && <input type="hidden" name="grouped" value="yes" />}
      {choices.map(({ id, name, products }, index) => (
        <div class="kit-choice">
          <label class="choice">
            <input type="radio" name="organization" value={id} checked={index === 0} />
            <span>{name}</span>
          </label>
          <Targets products={products} suffix={choices.length > 1 ? `.${id}` : ""} />
        </div>
      ))}
      <p>Connecting again replaces this app’s earlier organization and choices.</p>
    </fieldset>
  );
}
function Targets({ products, suffix }: { products: Product[]; suffix: string }) {
  return (
    <fieldset>
      <legend>Products this app may use in the selected organization</legend>
      {products.map((product) => (
        <label class="choice">
          <input
            type="checkbox"
            name={`product${suffix}`}
            value={product.id}
            checked={!product.personal}
          />
          <span>
            {product.name}
            {product.personal && <small>Personal. Requires separate permission.</small>}
          </span>
        </label>
      ))}
      {products.some((p) => !p.personal) && (
        <label class="choice">
          <input type="checkbox" name={`allProducts${suffix}`} value="yes" checked />
          <span>
            Allow all current and future work products
            <small>Personal products still require separate permission.</small>
          </span>
        </label>
      )}
      <p>Organization permissions and sharing still apply. Reconnect to change your choices.</p>
    </fieldset>
  );
}
