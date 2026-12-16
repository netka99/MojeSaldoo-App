.PHONY: images deploy

default:
	@echo Choose a target: images test container-test deploy

images:
	podman build \
		-f automation/containers/backend/Containerfile \
		-t mojesaldoo-backend:latest \
		.
	podman build \
		-f automation/containers/frontend/Containerfile \
		-t mojesaldoo-frontend:latest \
		.

test:
	@cd backend && make test

container-test:
	 @DJANGO_SECRET_KEY=test-secret podman compose --profile test run --rm --build backend-test



# Redeploy the app to the existing Hetzner VM (playbook tag `app`, no sudo): rebuilds the images locally, ships
# them over SSH and restarts the Quadlet services. Override on the CLI, e.g.
# `make deploy DEPLOY_HOST=1.2.3.4`. Extra ansible args: DEPLOY_ARGS="--check".
DEPLOY_HOST ?= www.mojesaldoo.com
DEPLOY_USER ?= zedr
DEPLOY_ARGS ?=

AUTOMATION_VENV ?= .venv
AUTOMATION_STAMP := $(AUTOMATION_VENV)/.automation-deps

# Local virtualenv with ansible + collections; rebuilt when the requirements change.
$(AUTOMATION_STAMP): automation/requirements.txt automation/vms/requirements.yml
	python3 -m venv $(AUTOMATION_VENV)
	$(AUTOMATION_VENV)/bin/pip install -r automation/requirements.txt
	$(AUTOMATION_VENV)/bin/ansible-galaxy collection install -r automation/vms/requirements.yml
	touch $@

deploy: $(AUTOMATION_STAMP)
	PATH="$(CURDIR)/$(AUTOMATION_VENV)/bin:$$PATH" \
	automation/vms/scripts/provision-vm.sh \
		-H $(DEPLOY_HOST) \
		-u $(DEPLOY_USER) \
		--tags app \
		$(DEPLOY_ARGS)
