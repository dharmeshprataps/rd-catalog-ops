const params = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, '', location.pathname);
const form = document.querySelector('#reset');
const result = document.querySelector('#result');
const email=params.get('email'), shopSlug=params.get('shopSlug'), token=params.get('token'), expires=Number(params.get('expires'));
if (email && /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(shopSlug) && /^[a-f0-9]{64}$/.test(token)) {
  document.querySelector('#login').href='/seller/'+shopSlug;
  document.querySelector('#account').textContent=email;
  if (expires>Date.now()) {
    form.hidden=false;
    document.querySelector('#help').hidden=true;
  } else result.textContent='This link has expired.';
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  const button=form.querySelector('button');
  button.disabled=true;
  try {
    const response=await fetch('/api/platform/auth/recover',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,shopSlug,token,expires,password:form.elements.password.value})});
    const data=await response.json();
    if(!response.ok || data.reset!==true) throw Error(data.error || 'Could not reset the password.');
    form.reset(); form.hidden=true;
    result.textContent='Password updated. Sign in with your new password.';
  } catch(error) { result.textContent=error.message; }
  finally {button.disabled=false;}
});
