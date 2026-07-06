#!/usr/bin/env bash
# Wrapper for ../playbooks/create-vm.yml: creates (or reuses) a Hetzner Cloud
# server and then provisions it via ../../vms/playbooks/provision-vm.yml, which
# the playbook imports. This is the cloud counterpart of
# ../../vms/scripts/create-vm.sh (which creates a local libvirt VM).
#
# Both the creation and the provisioning happen in one run: the playbook adds
# the new server to the `mojesaldoo_vms` group in-memory and connects to it as
# root with the SSH key registered with Hetzner, so no inventory file is needed.
#
# Requirements (checked below):
#   - a Hetzner Cloud API token with Read & Write, in $HCLOUD_TOKEN
#   - the hetzner.hcloud collection and the `hcloud` Python library
#     (pip install -r ../requirements.txt; ansible-galaxy collection install
#      -r ../requirements.yml)
#   - an SSH keypair usable non-interactively (loaded in ssh-agent if it has a
#     passphrase)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLAYBOOK="${SCRIPT_DIR}/../playbooks/create-vm.yml"

# The server is brand new, so its host key is not in known_hosts and Ansible
# would otherwise stall on a fingerprint prompt. The playbook passes
# StrictHostKeyChecking=no to the underlying ssh as well.
export ANSIBLE_HOST_KEY_CHECKING=False

usage() {
  cat <<'EOF'
Usage: create-vm.sh [cloud_hostname] [-t server_type] [-i image] [-l location]
                    [-k ssh_private_key_file] [-p ssh_port]
                    [ansible-playbook-args...]

  [cloud_hostname]  Hetzner server name (default: web-1). An existing server
                    with this name is reused rather than recreated.
  -t server_type    Hetzner server type (default: cpx12)
  -i image          Hetzner image (default: centos-stream-10)
  -l location       Hetzner location, e.g. nbg1 or fsn1 (default: nbg1)
  -k private_key    Local SSH private key to register with Hetzner (its .pub
                    is uploaded) and connect with (default: ~/.ssh/id_ed25519)
  -p ssh_port       SSH port to wait for and connect on (default: 22)

The real TLS certificate for www.mojesaldoo.com is passed to the provisioning
playbook automatically:

  -e mojesaldoo_tls_cert_file=certs/www_mojesaldoo_com.crt
  -e mojesaldoo_tls_key_file=secrets/mojesaldoo.key
  -e mojesaldoo_tls_chain_file=certs/www_mojesaldoo_com.ca-bundle

If any of those files is missing the script warns and the playbook falls back
to a self-signed certificate. Re-passing any of them as an extra argument
overrides the default (the last -e for a given var wins).

Any other argument is passed straight through to ansible-playbook. Use `--`
to force pass-through of something that would otherwise be read as one of the
options above.

Environment:
  HCLOUD_TOKEN      Hetzner Cloud API token (Read & Write). Required.

Examples:
  # Create/provision the default web-1 server
  export HCLOUD_TOKEN=...
  create-vm.sh

  # A bigger server in Falkenstein, under a different name
  create-vm.sh web-2 -t cpx22 -l fsn1

  # Override the default certificate paths
  create-vm.sh -e mojesaldoo_tls_cert_file=certs/other.crt \
    -e mojesaldoo_tls_key_file=secrets/other.key
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

cloud_hostname=""
server_type=""
image=""
location=""
priv_key="${HOME}/.ssh/id_ed25519"
ssh_port=""
extra_args=()

if [[ $# -gt 0 && "$1" != -* ]]; then
  cloud_hostname="$1"
  shift
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    -t) server_type="$2"; shift 2 ;;
    -i) image="$2"; shift 2 ;;
    -l) location="$2"; shift 2 ;;
    -k) priv_key="$2"; shift 2 ;;
    -p) ssh_port="$2"; shift 2 ;;
    --)
      shift
      extra_args+=("$@")
      break
      ;;
    # Anything this script doesn't claim is forwarded verbatim to
    # ansible-playbook, so `-e foo=bar`, `--tags`, `--check` etc. work without
    # a `--` separator. Order is preserved, so multi-token options keep their
    # values. The trade-off is that a mistyped flag is no longer caught here —
    # ansible-playbook rejects it instead.
    *)
      extra_args+=("$1")
      shift
      ;;
  esac
done

# Preflight: an empty/absent token makes every hcloud_* module fail with the
# rather opaque "unable to authenticate (unauthorized)".
if [[ -z "${HCLOUD_TOKEN:-}" ]]; then
  echo "error: HCLOUD_TOKEN is not set." >&2
  echo "Create a Read & Write API token for the project in the Hetzner Cloud" >&2
  echo "console (Security -> API tokens), then:" >&2
  echo "    export HCLOUD_TOKEN=<token>" >&2
  exit 1
fi

# Preflight: the playbook uses the hetzner.hcloud modules, which in turn need
# the hcloud Python library in the same interpreter Ansible runs with.
if ! ansible-doc -t module hetzner.hcloud.hcloud_server >/dev/null 2>&1; then
  echo "error: the hetzner.hcloud Ansible collection is not installed." >&2
  echo "    ansible-galaxy collection install -r ${SCRIPT_DIR}/../requirements.yml" >&2
  exit 1
fi
if ! python3 -c "import hcloud" >/dev/null 2>&1; then
  echo "warning: the 'hcloud' Python library was not found for python3." >&2
  echo "If the playbook fails with a missing-library error, install it:" >&2
  echo "    pip install -r ${SCRIPT_DIR}/../requirements.txt" >&2
fi

# Preflight: Ansible connects to the new server with key auth, non-interactively.
# A passphrase-protected key that isn't loaded into ssh-agent fails at
# "Permission denied (publickey)" with no obvious cause.
pub_key="${priv_key}.pub"
if [[ ! -f "${pub_key}" ]]; then
  echo "error: SSH public key '${pub_key}' not found (override with -k)." >&2
  exit 1
fi
if ! ssh-add -l >/dev/null 2>&1; then
  # No identities in the agent — usable only if the private key is unencrypted.
  if [[ ! -f "${priv_key}" ]] || ! ssh-keygen -y -P "" -f "${priv_key}" >/dev/null 2>&1; then
    echo "error: cannot authenticate to the server non-interactively." >&2
    echo "Your SSH key ('${priv_key}') appears to be passphrase-protected and is" >&2
    echo "not loaded into ssh-agent, so key-based auth will silently fail." >&2
    echo "Load it first, then re-run this script:" >&2
    echo "    ssh-add ${priv_key}" >&2
    exit 1
  fi
fi

# The real TLS certificate for www.mojesaldoo.com, passed to the provisioning
# playbook that create-vm.yml imports. Relative paths are resolved against the
# repo root by the playbook, so these work from any working directory. Without
# them the playbook falls back to a self-signed certificate, so if the files
# are missing (e.g. secrets/ not checked out) warn and let that happen rather
# than failing the whole run.
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
tls_cert_file="certs/www_mojesaldoo_com.crt"
tls_key_file="secrets/mojesaldoo.key"
tls_chain_file="certs/www_mojesaldoo_com.ca-bundle"

tls_vars=()
missing_tls=()
for f in "${tls_cert_file}" "${tls_key_file}" "${tls_chain_file}"; do
  [[ -f "${REPO_ROOT}/${f}" ]] || missing_tls+=("${f}")
done
if [[ ${#missing_tls[@]} -eq 0 ]]; then
  tls_vars=(
    -e "mojesaldoo_tls_cert_file=${tls_cert_file}"
    -e "mojesaldoo_tls_key_file=${tls_key_file}"
    -e "mojesaldoo_tls_chain_file=${tls_chain_file}"
  )
else
  echo "warning: TLS material not found under ${REPO_ROOT}:" >&2
  printf '    %s\n' "${missing_tls[@]}" >&2
  echo "Provisioning will fall back to a self-signed certificate." >&2
fi

extra_vars=(-e "ssh_private_key_file=${priv_key}" "${tls_vars[@]}")
[[ -n "${cloud_hostname}" ]] && extra_vars+=(-e "cloud_hostname=${cloud_hostname}")
[[ -n "${server_type}" ]] && extra_vars+=(-e "cloud_server_type=${server_type}")
[[ -n "${image}" ]] && extra_vars+=(-e "cloud_image=${image}")
[[ -n "${location}" ]] && extra_vars+=(-e "cloud_location=${location}")
[[ -n "${ssh_port}" ]] && extra_vars+=(-e "ssh_port=${ssh_port}")

# Deliberately run without -i: the playbook creates the play host itself with
# add_host, and ../inventory.yml puts www.mojesaldoo.com in `mojesaldoo_vms` —
# the very group the imported provisioning playbook targets, so passing it
# would re-provision production alongside the new server. Silence the "no
# inventory was parsed" / implicit-localhost warnings that follow from that.
export ANSIBLE_INVENTORY_UNPARSED_WARNING=False
export ANSIBLE_LOCALHOST_WARNING=False

exec ansible-playbook "${PLAYBOOK}" "${extra_vars[@]}" "${extra_args[@]}"
